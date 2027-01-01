# Public boundary diagnostics

Public repository checks reject restricted content and report a safe location and category. Matching text, restricted path names, and the names of individual private repositories must stay out of public diagnostics and configuration. Keep the existing merge protection in effect during this change.

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：security
- 决策边界：公开检查保留命中能力，仅对外输出类型和安全位置，并移除规则里直接列出的单个内部仓名。

### 对标 1：Gitleaks

- 来源：gitleaks/gitleaks
- 固定版本：v8.30.1
- 证据引用：[Gitleaks command flags](https://github.com/gitleaks/gitleaks/blob/v8.30.1/README.md#usage)
- 证据等级：source-read
- 许可证核验：MIT。未复制实现。
- 借鉴点：诊断输出隐藏命中值，同时保留失败状态和可以公开的定位。
- 不采用及原因：直接替换仓内策略会丢失项目已有的本机路径、签名身份和目录规则。
- 反面样本或已知限制：凭据脱敏不能替代对路径和业务信息的检查。

### 对标 2：GitHub Actions

- 来源：GitHub Actions
- 固定版本：2027-01-01 官方文档
- 证据引用：[Masking a value in a log](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands#masking-a-value-in-a-log)
- 证据等级：official-doc
- 许可证核验：仅参考公开文档。未复制代码或资产。
- 借鉴点：以合成值复核实际日志输出，覆盖失败路径。
- 不采用及原因：不依赖运行环境预先注册敏感值，保障本地检查和 CI 的输出一致。
- 反面样本或已知限制：运行时遮盖依赖执行顺序和被注册的值，无法保护另一种执行环境。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 基于现状最小改动：保留逐字规则并在日志端遮盖 | 局部修改 | 规则本身仍保存专用名称 | 本机终端和测试执行环境仍可能显示原文 | 放弃 |
| 保留结构化匹配并默认只输出安全字段 | 提交、日志和 PR 检查使用相同原则 | 需要验证名称族匹配范围与误报 | 合成仓名及旧规则明确覆盖的名称必须继续被拒绝 | 采用 |

### 证伪条件与最小验证

- 推翻条件：已知命中类型漏报、合成值出现在诊断中，或正常索引无法通过。
- 最小实验：对两种公开检查分别输入合成敏感值与正常值，比较失败状态、定位及输出内容。
- 原创与许可证声明：本仓实现，未复用第三方源码或资产。

## 回归验证

### Pull request body failure reports a category only

- 输入范围：含合成内部业务短语的 PR 正文，以及干净正文、带后缀的仓库类别名称、用户目录和签名身份夹具。
- 性质：命中继续返回失败，检查结果不包含命中的原句。
- 属性用例：`scripts/check-pr-body.test.mjs`
- 撤回后失败：保持新增用例，在原实现下运行两个边界测试文件，PR 正文用例因包含合成值而得到 true，断言期望 false。
- 恢复后通过：相同两个测试文件共 9 项全部通过，普通正文与现有拒绝类别仍覆盖。

### Indexed files report only safe paths and categories

- 输入范围：暂存文件中包含合成业务短语，同一短语出现在文件名与路由源文件名，另有签名身份文件名和包含合成上游序号的内置目录。
- 性质：报告保留正常文件名和行号，命中值与命中的文件名不出现在诊断中。
- 属性用例：`scripts/verify-public-boundaries.test.mjs`
- 撤回后失败：保持新增用例，在原实现下运行两个边界测试文件，公开输出中包含合成值，业务断言得到 true，期望 false。
- 恢复后通过：相同两个测试文件共 9 项全部通过，并覆盖软链、平台路径、签名身份、路由和仅暂存检查。
