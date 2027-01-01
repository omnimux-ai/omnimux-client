# Privacy checks for outgoing Git objects

A configured Git hook checks Git's actual outgoing references. It checks each newly sent commit, including earlier commits whose content was removed later. Browser review and CI provide additional validation after a push. GitHub's configured push protection still controls provider credential patterns before content reaches the remote.

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：security
- 决策边界：推送前检查实际待推引用和历史对象。限制归档资源，避免扫描候选值进入输出，保留平台与合并门禁。

### 对标 1：Git

- 来源：git/git
- 固定版本：2.54.0
- 证据引用：[pre-push hook](https://git-scm.com/docs/githooks#_pre_push)
- 证据等级：official-doc
- 许可证核验：GPL-2.0。使用本机命令接口，未复用源码。
- 借鉴点：使用 Git 提供的待推引用与服务器旧对象。拒绝时由 Git 停止发送。
- 不采用及原因：索引快照和单一差异基线不能代表实际推送内容。
- 反面样本或已知限制：未配置仓库钩子的克隆不执行该检查。

### 对标 2：Gitleaks

- 来源：gitleaks/gitleaks
- 固定版本：v8.30.1
- 证据引用：[Gitleaks configuration and scan commands](https://github.com/gitleaks/gitleaks/blob/v8.30.1/README.md#configuration)
- 证据等级：source-read
- 许可证核验：MIT。复用命令，未复制第三方实现。
- 借鉴点：分别使用 Git、标准输入和目录扫描。复用受审规则，限定白名单路径与样本。
- 不采用及原因：不上传或直接展示完整扫描报告。文件名、归档成员和诊断文本可能含受限内容。
- 反面样本或已知限制：Git 模式面向差异，无法单凭此模式检查压缩包和提交说明。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 基于现状最小改动：复用索引和目录检查 | 实现简单 | 仅看当前状态 | 中间提交加入又删除的值仍会推送 | 放弃 |
| 接收真实推送引用并检查新增提交 | 封住中间提交，保留常用推送流程 | 需有远端基线，并限制归档资源 | 未配置钩子时仍依靠 GitHub 保护与合并检查 | 采用 |

### 证伪条件与最小验证

- 推翻条件：合法新分支不能推送、在同一次推送里先加入再删除的样本能绕过，或发现扫描错误却判定通过。
- 最小实验：隔离 Git 裸仓实推合成样本与正常分支，验证阻断、多引用、归档读取和白名单精确匹配。
- 原创与许可证声明：本仓实现，复用已使用的 Git、Gitleaks 与 tar 命令。

## 回归验证

### 推送检查保留待推的中间提交

- 输入范围：以已知远端为基线的普通推送、新分支、多引用、提交说明、早期加入后删除的文本和归档夹具。
- 性质：命中任一待推内容即阻断，诊断仅报告类别。可检查的正常内容通过。缺少基线或支持的归档损坏时显式失败。
- 属性用例：`scripts/check-outgoing-privacy.test.mjs`
- 撤回后失败：原有钩子只有提交前暂存检查，本地裸仓会接收合成样本与正常分支。撤回夹具功能的真实推送结果记于 PR 验收。
- 恢复后通过：本地裸仓实际拒绝混合推送，远端两个目标引用均未创建，单独推送正常引用成功。测试还覆盖中间提交、远端已有分支引用、公开目录标签、tarball 内的业务文本与合成凭据。

### 扫描例外同时约束规则、路径和样本

- 输入范围：相同的合成测试赋值写在已批准夹具路径，以及其他普通文件中。
- 性质：只有已批准的具体匹配在对应路径下可通过，换文件或换值不会沿用其许可。
- 属性用例：`scripts/check-outgoing-privacy.test.mjs`
- 撤回后失败：将批准规则还原为只有路径条件的匹配，许可文件中另一检测值会被放行。
- 恢复后通过：明确绑定路径与匹配内容，批准位置和样本通过，换位置或换值时 Gitleaks 拒绝。第三方 CrUX 归档额外用已核对的公开值摘要识别该值，再扫描同一行的其余内容。
