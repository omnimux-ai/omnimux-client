# 重大决策对标调研 CI 门禁（#1032）

## 假设

基于提交范围内的路径分类、目录新增探测与 `package.json` 运行时依赖语义对比判定 `L2-Heavy` / `L2-Light` 触发级别，并在同一提交范围内校验 `specs/*.md` 的结构化调研区块与显式豁免边界，能够在零第三方依赖且不依赖 GitHub REST API 写入权限的前提下，在本地开发、`pull_request` 与 `merge_group` 队列中一致拦截缺失或敷衍的重大决策调研。

## 证伪方式

在 `plugins/scripts/verify-decision-research.test.mjs` 中使用临时 Git 夹具仓覆盖路径触发、运行时依赖对比、反敷衍拦截、不可豁免高危路径与 `merge_group` 基线隔离，并对本 PR 自身提交直接运行严格模式 `node plugins/scripts/verify-decision-research.mjs . origin/main --head HEAD`（不加 `--warn-only`）验证通过；若发生漏检高危路径、放行占位模板或误伤常规 `L1` 改动，即视为当前判定规则失效。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：为 omnimux-client 提供零第三方依赖的重大决策调研确定性 CI 校验脚本，支持本地、pull_request 与 merge_group 统一口径运行，首期在 quality-gate.yml 以 `--warn-only` 灰度校准误报率、单测强制阻断。

### 对标 1：actions/labeler

- 来源：actions/labeler
- 固定版本：720a775701cf71475f3dc6170f56983c53e560da
- 证据引用：https://github.com/actions/labeler/blob/720a775701cf71475f3dc6170f56983c53e560da/src/changedFiles.ts 、 https://github.com/actions/labeler/blob/720a775701cf71475f3dc6170f56983c53e560da/src/api/get-changed-files.ts 、 https://github.com/actions/labeler/issues/12 、 https://github.com/actions/labeler/pull/923
- 证据等级：source-read
- 许可证核验：MIT（仅借鉴声明式路径分类与匹配原因输出思路，未复制代码或配置资产）
- 借鉴点：使用声明式路径模式集合区分不同变更面，并在报告中明确输出命中的规则编号与文件清单，便于作者定位触发来源。
- 不采用及原因：不采用其依赖 GitHub REST API `pulls.listFiles` 获取变更文件的方式，因为在 `merge_group` 队列、本地预检与受限 Fork Token（Issue #12）下不可用，且纯文件列表无法区分 `package.json` 改 `scripts` 与新增运行时依赖。
- 反面样本或已知限制：Issue #12 暴露只读或 Fork PR 令牌调用接口报 `Resource not accessible by integration`；PR #923 暴露大 PR 变更文件数爆炸须额外限流；纯路径匹配无法感知文件内部依赖语义变化。

### 对标 2：danger/danger-js

- 来源：danger/danger-js
- 固定版本：c407f10cc5bd369c759903803a4e3c96add3b27b
- 证据引用：https://github.com/danger/danger-js/blob/c407f10cc5bd369c759903803a4e3c96add3b27b/source/dsl/DangerResults.ts 、 https://github.com/danger/danger-js/issues/571 、 https://github.com/danger/danger-js/issues/1031
- 证据等级：source-read
- 许可证核验：MIT（仅借鉴 fail / warn 分级结果结构，未引入包或复制源码）
- 借鉴点：将规则输出清晰区分为阻断项与告警项（`DangerResults` 中的 `fails` / `warnings`），并输出面向终端与 JSON 消费的结构化报告。
- 不采用及原因：不引入 DangerJS 运行时及动态 Dangerfile 转译执行链，避免增加 CI 依赖体积、转译复杂度与 PR 评论写权限依赖。
- 反面样本或已知限制：Issue #571 暴露默认 `maxBuffer` 在大 diff 本地执行时崩溃；Issue #1031 暴露在 GitHub Actions 受限权限下写回 PR 评论报 403 且产生重复评论。

### 对标 3：open-policy-agent/conftest

- 来源：open-policy-agent/conftest
- 固定版本：f51e3b9add90187dadb26a03b7c6503323908284
- 证据引用：https://github.com/open-policy-agent/conftest/blob/f51e3b9add90187dadb26a03b7c6503323908284/policy/engine.go 、 https://github.com/open-policy-agent/conftest/blob/f51e3b9add90187dadb26a03b7c6503323908284/runner/test.go 、 https://github.com/open-policy-agent/conftest/issues/106 、 https://github.com/open-policy-agent/conftest/issues/567
- 证据等级：source-read
- 许可证核验：Apache-2.0（仅借鉴 Failures / Warnings / Exceptions 三态判定与 `--no-fail` / `--fail-on-warn` 灰度开关概念，全部代码原创实现，未复制源码）
- 借鉴点：将校验结论建模为失败、告警与显式例外（Exceptions），并通过 CLI 灰度开关（类似 `runner/test.go` 的 `NoFail` / `FailOnWarn`）支持先行观测再切阻断。
- 不采用及原因：不引入外部 Go 二进制与 Rego DSL，否则无法融入本仓零依赖 Node `plugins/scripts/verify-*.mjs` 治理体系与 `governance-registry.mjs` 静态 AST 审计。
- 反面样本或已知限制：Issue #106 暴露多文档 YAML 解析边界问题；Issue #567 暴露容器环境拉取私有策略仓的认证摩擦；且维护 Rego 规则增加团队额外语言成本。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 零开发成本，仅靠 P1 文档与 PR 模板人工复核 | 无自动拦截，容易漏查固定版本缺失、占位符与高危路径绕过 | 并发 PR 或快速修复分支跳过人工逐字段核对时静默失效 | 放弃 |
| 方案 B（零依赖 Node 确定性门禁脚本） | 原生适配 `git diff`、`merge_group`、`governance-registry.mjs` 静态审计与 `--warn-only` 灰度，支持本地与 CI 同口径 | 无法校验外部 URL 内容语义真实性（需下游独立评审补齐），且路径正则需随灰度数据微调 | 当单仓出现跨工作区全新目录命名习惯而未同步更新触发规则时会出现漏触发 | 采用 |
| 方案 C（引入 DangerJS 或 Conftest 外部工具） | 现成 DSL 或评论集成能力 | 增加外部二进制/依赖安装与权限摩擦，无法满足本仓零依赖治理脚本与无评论写权限的 Fork / `merge_group` 场景 | 在 `merge_group` 或只读令牌环境中触发 403/无 PR 号报错，且增加 CI 冷启动时间 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若在灰度期发现路径判定对常规 `L1` 修改产生持续高误报，或无法通过纯 `git diff` 覆盖关键高危契约变更，且调整触发规则后仍无法收敛，则应推翻当前触发规则并重设分级信号。
- 最小实验：编写 `verify-decision-research.test.mjs` 在临时 Git 夹具仓运行全量边界用例，并在本 PR 自身提交上以严格模式实跑 `node plugins/scripts/verify-decision-research.mjs . origin/main --head HEAD` 确认退出码为 0。
- 原创与许可证声明：全部门禁脚本与测试代码均为原创实现，未复制任何第三方代码或配置资产；参考的 Apache-2.0 项目 `open-policy-agent/conftest` 仅借鉴其三态判定与灰度开关理念。
