# 并发合入提速与发布分支解耦（#1298）

## 假设

1. 将汇总全部桌面随包插件哈希的根目录 `bundle.lock.json` 从 Git 提交物改为无状态实时校验（并保留打包产物与本地检出的一致性字节校验），在不削弱发布载荷安全性的前提下，能消除跨插件及同插件并行 PR 因共享派生清单产生的冲突退队。
2. 允许桌面正式构建、R2 分发与 macOS 签名校验接受受保护且与 `app/dsh-desktop-next/package.json` 版本号严格一致的 `release/v<semver>` 发布分支（与 `main` 并列），并配合 GitHub Ruleset 强制 5 项必查与禁止强推/删除，能够彻底解耦发版稳定验证与主干并行开发，无需冻结 `main` 或将无关 PR 转为草稿。
3. 仓库启用 Auto-Merge、关闭经典分支保护重复的 `strict` 检查并升级合并队列为 `max_entries_to_build=3`、`max_entries_to_merge=3`、`min_entries_to_merge=1`、`min_entries_to_merge_wait_minutes=1` 后，就绪 PR 可自动入队并并发构建批量合入。

## 证伪方式

1. 若移除根 `bundle.lock.json` 后，`verify-packaged-plugins.mjs` 放过入口字节被篡改、符号链接替代或 `!` 排除文件泄露的 payload，或 `bundle-lock.mjs --check` 未能拦截重新写入根目录的 `bundle.lock.json`，则方案 1 被证伪。
2. 若 `release-mac.ts`、`verify-build-info.ts`、`release.yml` 或 `r2-publish.yml` 放行任意非 `main` 分支（如 `feat/*`）、版本号与 `package.json` 不一致的 `release/v*` 分支、脏工作树或未推送提交，则方案 2 被证伪。
3. 若本 PR 通过 `Auto-Merge` 无法自动进入合并队列，或合入后出现主干 CI 破坏且未能被队列拦截，则方案 3 配置须立即回滚调整。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：解决多会话并行提交插件 PR 时因单一派生清单冲突反复退队、单车道串行吞吐低以及桌面发版阻塞主干开发的工程问题；不可改动约束包括保留全部 5 项必查门禁、保留打包产物字节级与排除项核验、保持正式发布仅允许来自受保护且与包版本一致的远端干净分支。

### 对标 1：GitHub Merge Queue 并发构建与批量合入机制

- 来源：https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-a-merge-queue
- 固定版本：GitHub Docs（2026-12-27 核验）
- 证据引用：https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-a-merge-queue （Build concurrency、Merge limits、ALLGREEN 策略与 Auto-Merge 联动说明）
- 证据等级：official-doc
- 许可证核验：仅参考官方配置文档与平台内置能力，未复制任何代码或资产。
- 借鉴点：使用 `max_entries_to_build=3` 与 `max_entries_to_merge=3` 并保持 `min_entries_to_merge=1` 与 `ALLGREEN`，配合开启仓库 `allow_auto_merge` 并关闭与合并队列重叠的经典 `strict` 强制拉齐，消除人工排序与重复等待。
- 不采用及原因：不把 `max_entries_to_build` 一次性拉到 10 以上，避免每单 `merge_group` 并发抢占 Actions runner 反而放大排队延迟；不关闭 `ALLGREEN`，避免单批里一个坏单拖累其他正常 PR 无法精准剔除。
- 反面样本或已知限制：当多个 PR 修改同一共享文件且发生真实文本冲突时，队列仍会退队冲突项；若仅靠提升并发度而不移除派生汇总清单 `bundle.lock.json`，冲突退队仍会高频发生。

### 对标 2：Electron / Kubernetes 受保护发布分支模式

- 来源：https://www.electronjs.org/docs/latest/development/release-process
- 固定版本：Electron Release Process Docs（2026-12-27 核验）
- 证据引用：https://www.electronjs.org/docs/latest/development/release-process （Release branch stabilization 与 backport/cherry-pick 隔离主干开发的流程契约）
- 证据等级：official-doc
- 许可证核验：仅参考公开工程流程规范，所有校验代码与工作流改造均为本仓原创实现。
- 借鉴点：发版期从稳定 `main` 切出 `release/v<semver>` 分支承载多平台打包、验证与正式发布，通用修复通过 PR 回流 `main`；发布分支通过 Ruleset 施加禁止删除、禁止强推及与 `main` 同等的 5 项必需检查。
- 不采用及原因：不引入长期并行的多条主线（如 `develop`/`staging`），也不为每次小修开双分支，仅在桌面发版窗口切出短期 `release/v<semver>`，避免维护成本膨胀。
- 反面样本或已知限制：若放宽发布来源校验而不校验分支名与 `package.json` 版本号一致性，可能误把错误版本的分支发布到对应 tag 或 R2 渠道；因此本实现强制 `release/v<semver>` 后缀与包版本及 `inputs.version` 精确相等。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 仅靠人工约定发版优先级、维持 `bundle.lock.json` 与 `max_entries_to_build=1` | 零代码改动，但多会话并行时冲突退队与跨工具误冻结反复重演，吞吐持续恶化 | 任意两个插件 PR 同时就绪且先后合入时，第二个 PR 必然因 `bundle.lock.json` 冲突被踢出队列 | 放弃 |
| 方案 B（推荐方案） | 退役提交态 `bundle.lock.json` 改为实时与打包双校验 + 受保护 `release/v<semver>` 分支隔离发版 + 3 并发批量合并队列与 Auto-Merge | 在途已修改 `bundle.lock.json` 的 PR 需处理最后一次删除冲突；发版分支通用修复需 PR 回流 `main` | 若未来仍把跨插件构建产物哈希写回单一受跟踪根文件，会重新制造冲突热点 | 采用 |

### 证伪条件与最小验证

- 推翻条件：出现打包产物被篡改或排除文件泄露未被 `verify-packaged-plugins.mjs` 拦住，或发布脚本/工作流允许非受保护/版本不匹配的分支完成正式构建或 R2 发布，或合并队列并发 3 项后 CI 排队耗时显著恶化且持续超时。
- 最小实验：通过 `scripts/bundle-lock.test.mjs` 对无根清单通过、根清单回流阻断、越界 `link:` 阻断、payload 篡改/软链/泄露排除文件阻断做双向证伪；通过 `release-mac.spec.ts` 与 `verify-build-info.spec.ts` 验证 `main`、`release/v9.9.9`、版本不匹配 `release/v9.9.8` 与 `feat/demo` 的放行与拒绝；本 PR 自身使用新开启的 Auto-Merge 完成队列合入。
- 原创与许可证声明：全部脚本、工作流与测试用例均为本仓原创实现，未复制第三方代码或视觉资产；参考的官方文档均以链接标注来源。

## 旧标准变更

- `scripts/prepush-check.test.mjs` :: `runPrepushChecks collects all failures without short-circuiting and warns on dirty worktree`
  - 原断言：模拟 `bundle.lock.json is stale` 并断言失败提示包含 `node scripts/bundle-lock.mjs`。
  - 变更理由：根目录 `bundle.lock.json` 已退役改为实时解析校验，提示信息改为引导移除已退役的根 `bundle.lock.json` 或刷新 `dsh-version.json`。
  - 新期望证据：更新后的用例断言提示包含 `remove retired root bundle.lock.json`，并在本地 `node --test scripts/prepush-check.test.mjs` 全部通过（5/5）。
- `scripts/prepush-check.test.mjs` :: `runPrepushChecks --fix-lock regenerates stale bundle.lock.json and re-checks`
  - 原断言：`--fix-lock` 在 `workspace-check` 失败时重新调用 `scripts/bundle-lock.mjs` 生成根 `bundle.lock.json`。
  - 变更理由：根 `bundle.lock.json` 已退役且 `scripts/bundle-lock.mjs` 拒绝重新写回根文件，`--fix-lock` 改为清理已退役根 `bundle.lock.json` 或刷新过期 `dsh-version.json`。
  - 新期望证据：用例更名为 `runPrepushChecks --fix-lock refreshes stale dsh-version.json and re-checks` 并验证刷新 `dsh-version.json` 后重检通过（同时在 `scripts/bundle-lock.test.mjs` 新增 6 条双向证伪测试覆盖根清单回流阻断与实时打包校验）。
- `plugins/scripts/docs-drift.test.mjs` :: `drift verification feeds the required job from PR and merge-group comparisons`
  - 原断言：`workflow.on.pull_request.branches` 严格等于 `['main']`。
  - 变更理由：本 PR 将 `quality-gate.yml` 的 PR 触发分支扩展为 `['main', 'release/v*']`，使受保护发布分支上的修复 PR 同样跑齐完整 `Static L0 QA & Tests` 必需检查。
  - 新期望证据：更新后的断言验证 `workflow.on.pull_request.branches` 严格等于 `['main', 'release/v*']`，本地 `node --test plugins/scripts/docs-drift.test.mjs` 通过。

## 回归验证

### releaseMac 单架构发布入口遗漏版本核对

- 输入范围：`releaseMac()` 在 `release/v9.9.8` 与 `app/dsh-desktop-next/package.json` 版本 `9.9.9` 不匹配时的默认来源校验路径。
- 性质：单架构 macOS 发布入口必须传入仓库根目录并在任意构建命令执行前拒绝版本号不匹配的发布分支。
- 属性用例：`app/dsh-desktop-next/tests/shared/release-mac.spec.ts`
- 撤回后失败：仅撤回 `release-mac.ts` 路径修复（改为传 `resolve(options.desktopRoot, '..')`）运行定向用例，实际报错 `release source check: branch release/v9.9.8 requires a readable package version to verify against`，未命中版本不匹配预期 `/does not match package version 9\.9\.9/`（退出码 1）。
- 恢复后通过：恢复 `resolve(options.desktopRoot, '..', '..')` 后运行同一用例全部通过（1 passed），退出码 0。
