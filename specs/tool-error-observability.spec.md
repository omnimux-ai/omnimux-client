# 本机集中工具错误滚动日志与一键汇总脚本

关联工单：#1436
基准提交：`17942e5b0`

## 假设

在完成第 1 至第 4 批工具调用加固后，产品仍然缺乏跨会话的本机排障入口：`omnimux-analytics` 仅上报不含参数与错误正文的规范错误码，`omnimux:media-logs` 仅覆盖媒体生成任务，开发者与 QA 只能按会话 ID 逐个翻查会话记录。

在中枢宿主（`omnimux`）挂载一个纯异步、只落盘失败记录、按天与体积滚动并自动清理旧文件的 NDJSON 日志，再配一个零依赖汇总 CLI（`corepack pnpm tool:errors`），即可在不影响工具性能且不泄露凭据的前提下秒级定位近期高频失败、错误码与对应会话。

## 证伪方式

- 若成功工具调用仍触发磁盘写入，或 `tool-error-log.js` 出现同步文件系统调用，说明性能/宿主线程边界不成立。
- 若 API Key、Bearer/Basic、JWT、PEM、URL 凭据、base64 data URI 或敏感参数键原样落盘，或允许写入软链目标，说明安全契约失效。
- 若 `apply(ctx)` 真实挂载后，抛异常失败与非抛出式失败信封未能通过 `corepack pnpm tool:errors` 正确汇总，或损坏行导致命令崩溃，说明端到端可观测性不成立。
- 可执行验证命令：`node --test plugins/plugins/omnimux/src/session/tool-error-log.test.js`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在中枢宿主侧新增 `$DSH_HOME/omnimux/tool-error-logs/` 滚动失败日志与 `corepack pnpm tool:errors` 汇总脚本；不改变任何工具的返回值契约，不上传任何数据到远端，不修改 `budget-baseline.json`。

### 对标 1：仓内 `plugins/plugins/omnimux/src/media/task-log.js`

- 来源：`plugins/plugins/omnimux/src/media/task-log.js`
- 固定版本：`17942e5b0`
- 证据引用：`plugins/plugins/omnimux/src/media/task-log.js`（串行 `writeChain`、`O_APPEND`、单行 4 KiB 与单文件 5 MiB 轮转、`lastMediaLogFailure` 不向外抛错）
- 证据等级：source-read
- 许可证核验：仓内自有代码。
- 借鉴点：复用同一套产品自持目录布局（`$DSH_HOME/omnimux/<channel>/`）、异步串行写入、4 KiB 单行上限、5 MiB 滚动切分与“日志故障绝不反噬主流程”原则；额外补齐 `0o700`/`0o600` 权限、`O_NOFOLLOW` 防软链、重启续接当天最大序号与 14 文件保留清理。
- 不采用及原因：不写入无上限的单一日志文件，以免长期运行撑爆磁盘。
- 反面样本或已知限制：进程异常强杀时，仍在异步写队列中的最后 1 条记录可能丢失。

### 对标 2：仓内 `plugins/plugins/omnimux-analytics/src/index.js` 与 `omnimux/src/session/task-anchor.js`

- 来源：`plugins/plugins/omnimux/src/session/task-anchor.js`
- 固定版本：`17942e5b0`
- 证据引用：`plugins/plugins/omnimux/src/session/task-anchor.js`（`inspectToolResultFailure` 统一识别抛出异常与结构化失败信封）
- 证据等级：source-read
- 许可证核验：仓内自有代码。
- 借鉴点：直接复用 `inspectToolResultFailure` 与 `resolveManagedToolDomain`，保证云端计数、任务锚点与本机排障日志对“什么算失败”的判定完全同源。
- 不采用及原因：不在 `omnimux-analytics` 上报通道放开参数或错误正文，保持云端埋点零隐私载荷红线。
- 反面样本或已知限制：对于既不抛异常也不符合 `{ ok: false }` / `{ ok: true, applied: false, code }` / `{ error }` 结构的纯自然语言错误文本，仍无法自动归类。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（扩展云端 Umami 上报参数与报错正文） | 无需本机查文件 | 直接突破隐私红线，容易把用户素材、提示词或密钥外传 | 报错回显用户输入或本地路径即造成泄露 | 放弃 |
| 方案 B（仅写一个现场临时排查脚本扫描所有会话 jsonl） | 无需改宿主代码 | 每次都要全量扫描大体积会话文件，且依赖宿主内部存储布局变更 | 历史会话格式升级或体积膨胀时查询慢且易碎 | 放弃 |
| 方案 C（Hub 宿主挂载异步脱敏滚动日志 + 零依赖汇总 CLI） | 失败即落盘、默认跨所有会话汇总、隐私数据不出本机、复用了既有失败判定 | 新增一个轻量的 `tools/execute`/`tools/result` 监听与小体积磁盘占用（≤ 14 × 5 MiB） | 需要宿主进程重载/重启后开始捕获实时新错误 | 采用 |

### 证伪条件与最小验证

- 推翻条件：成功调用产生日志、`tool-error-log.js` 含同步文件 API、凭据或软链绕过测试失败、`apply(ctx)` 到 CLI 的端到端测试失败、`verify-plugin-load.mjs` 或 `prepush:check` 失败。
- 最小实验：`node --test plugins/plugins/omnimux/src/session/tool-error-log.test.js`、全量 `omnimux` 测试、`verify-plugin-load.mjs`、`test-agent-tools.mjs --all --budget`、`verify-product-baseline.mjs` 与 `prepush:check`。
- 原创与许可证声明：全部为仓内原创实现，未复制第三方代码或视觉资产。

## 触发依据

- 用户在完成 4 批工具调用加固后明确提出优先落地“本机集中工具错误日志 + 一键汇总脚本”，对应工单 #1436。

## 对标调研

- 主要参考 1：`plugins/plugins/omnimux/src/media/task-log.js`（`17942e5b0`）— 滚动 NDJSON 异步日志规范。
- 主要参考 2：`plugins/plugins/omnimux/src/session/task-anchor.js`（`17942e5b0`）— 失败信封统一识别。

## 备选方案对比

详见上表「备选方案与权衡」。

## 证伪条件

详见上文「证伪方式」与「证伪条件与最小验证」。

## 实施摘要

- 新增 `plugins/plugins/omnimux/src/session/tool-error-log.js`：纯异步写入 `$DSH_HOME/omnimux/tool-error-logs/tool-errors-YYYY-MM-DD[-seq].ndjson`，复用 `inspectToolResultFailure` 与 `resolveManagedToolDomain`，支持凭据/base64/敏感参数键脱敏、4 KiB 单行上限、5 MiB 切分与重启续接、14 文件保留清理和 `O_NOFOLLOW` 软链拒止，并提供 `summarizeToolErrorLogs` 与 `formatToolErrorSummary`。
- 在 `plugins/plugins/omnimux/src/host/apply.js` 挂载 `mountToolErrorLog(ctx)`。
- 新增 `plugins/plugins/omnimux/scripts/tool-errors.mjs`，并在根 `package.json` 与 `plugins/package.json` 注册 `tool:errors`，同时加入 `omnimux` `package.json` 的 `files` 与 `README.md` 说明。
- 新增 `plugins/plugins/omnimux/src/session/tool-error-log.test.js` 覆盖成功零写入、抛错/信封捕获、脱敏、截断、轮转、清理、软链拒止、损坏行容错及真实 `apply(ctx)` 到 CLI 的端到端链路。

## 回归验证

### 本机集中工具错误日志与一键汇总脚本

- 输入范围：成功调用与 `{ ok: true, errors: [] }` / `{ ok: true, error: null }` / `{ ok: true, applied: false }`；抛异常失败与 3 类结构化非抛出式失败信封；包含 `sk-`、Bearer、Basic、JWT、PEM、URL 凭据、GitHub/Google token、base64 data URI 和敏感参数键的载荷；超 4 KiB 文本；触发 5 MiB 轮转与 14 文件上限清理的多文件场景；软链日志文件与损坏 NDJSON 行。
- 性质：成功调用不创建日志目录或文件；失败全部被脱敏后写入并被 CLI 正确按插件/工具/错误码和会话汇总；超长行截断至 ≤ 4 KiB；软链写入被拒绝且外部文件未受改动。
- 属性用例：plugins/plugins/omnimux/src/session/tool-error-log.test.js
- 撤回后失败：执行 `git checkout 17942e5b0 -- plugins/plugins/omnimux/src/host/apply.js` 并运行 `node --test plugins/plugins/omnimux/src/session/tool-error-log.test.js`，输出 `pass 2, fail 1`（`apply(ctx)` 未挂载 `mountToolErrorLog`，报 `ENOENT` 无日志文件，`REVERT_EXIT=1`）。
- 恢复后通过：执行 `git checkout HEAD -- plugins/plugins/omnimux/src/host/apply.js` 并复跑同一命令，输出 `pass 3, fail 0`（`RESTORE_EXIT=0`）。
