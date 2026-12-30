# Agent 主导的本地桌面端发布控制面与解耦更新基建

关联工单：#1553、#1569、#1585、#1598

## 假设

如果把更新渠道与版本号解耦（允许同一份正式签名 `x.y.z` 产物先晋升 `beta` 验证、再晋升 `stable` 且不改写官网 `releases/latest/*`），补齐同版本单调放量与受审计的紧急清单止血回切守卫，并用零特权本地回环演练与不可变候选账本（`release-ctl`）统一收口，Agent 就能在无管理员权限、无生产凭据的隔离工作树内确定性地完成发布前校验、演练、方案生成与审批卡产出，避免半成品或未验证更新直接推送给全部桌面用户。

## 证伪方式

在独立工作树中运行 `yarn test:release-guards`、`corepack pnpm release:drill --json`、`corepack pnpm release:ctl status --json` 与 `corepack pnpm prepush:check --strict-research`；若以下任一断言失败，即证伪当前设计：① 普通 `x.y.z` 产物无法生成并通过 `beta` 清单校验或误改写 `releases/latest/*`；② `rollout` 放行了 `30 -> 10` 回退或哈希漂移；③ `stop-bleed` 放行了缺原因、预期线上版本不匹配、产物不可达或已升级用户被降级；④ 零特权回环演练无法使用真实 `omnimux-updater` 模块拦截篡改签名或篡改安装包。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow, architecture
- 决策边界：将 DSH 官方整包锁版、模块分层、一次打包多渠道晋升、单调放量、自动快照归档与紧急止血回切方法论从本地控制面同步对齐至云端 `r2-publish.yml` 与 `release.yml` 工作流；新增可单测规划器 `r2-publish-plan.mjs`、按渠道裁剪的 `cf-purge-cache.mjs --channel`、R2 `api/desktop/snapshots/<channel>/v<version>/` 自动归档与云端 `stop-bleed` 远程快照拉取、`verify --expected-rollout-percentage`，并将市场索引与素材同步严格限定到 `publish` + `stable`；不修改桌面客户端运行时代码、不新增第三条渠道。

### 对标 1：deepseek-ai/deepseek-harness

- 来源：deepseek-ai/deepseek-harness
- 固定版本：a27af8b2726eccfcbdbffc1c79b5100248bb81bc
- 证据引用：app/deepseek-harness/.agents/notes/implemented/architecture/2026-11-25-desktop-channel-convergence-and-decoupled-publishing.zh.md, app/deepseek-harness/apps/desktop-publisher/src/desktop-rollout.ts, app/deepseek-harness/apps/desktop/publishing/ci/README.zh.md
- 证据等级：source-read
- 许可证核验：MIT License（app/deepseek-harness/LICENSE）；仅借鉴发布解耦、单调放量与止血回切工程模式，全新原创实现
- 借鉴点：构建一次产物后与目标发布渠道解耦、按 `stagingPercentage` 仅增不减调整灰度比例且写前复核远端当前清单防止并发覆盖，并将紧急回切限定为只修改更新清单、不降级已安装客户端。
- 不采用及原因：不采用人工填写 GitHub Actions 表单与 `package_run_id` 路由（改用 Agent 机器可读本地状态机 CLI 与 `--json` 契约），不在本次新增第三条 `nightly` 客户端渠道（复用现有 `beta` + `stable` 与 `plugin-tiers.json` 默认关闭分层）。
- 反面样本或已知限制：回切清单无法让已升级到问题版本的设备自动降级，须配合更高版本前向修复；无锁多写方同时改清单存在覆盖风险，需在每次放量或回切前强校验线上当前版本与产物哈希。

### 对标 2：electron-userland/electron-builder (electron-updater)

- 来源：electron-userland/electron-builder
- 固定版本：6.8.9
- 证据引用：app/deepseek-harness/apps/desktop/src/updates/electron-updater/channel.ts, app/deepseek-harness/apps/desktop/src/updates/electron-updater/provider.ts, app/deepseek-harness/apps/desktop/package.json
- 证据等级：source-read, official-doc
- 许可证核验：MIT License；本仓继续使用自研 Manifest v2 + Ed25519 更新器（app/dsh-desktop-next/src/omnimux-updater/），不引入 electron-updater 运行时依赖
- 借鉴点：基于持久化匿名设备 ID 的确定性百分比灰度分桶（`stagingPercentage`），以及渠道切换时显式关闭 `allowDowngrade` 的防降级不变量。
- 不采用及原因：不改用 YAML feed + `electron-updater` 替换现有自研 Manifest v2，因为现有 Ed25519 签名清单与不可变版本 URL 已随正式版分发且具备更强篡改防护。
- 反面样本或已知限制：`electron-updater` 的 channel setter 会隐式开启 `allowDowngrade` 且 `GenericProvider` 无法容忍 `204` 空响应；本仓通过 Manifest v2 显式校验、独立发布守卫与前向修复规避。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 保留现有十余个独立脚本与 `channelForVersion` 硬绑定，仅在文档中提醒人工按步骤执行 | 无法把同一份 `x.y.z` 包先晋升 `beta` 再升 `stable`，`rollout` 仍被版本前进守卫拦截，本地演练仍需 sudo 改 hosts | Agent 无管理员权限无法跑演练；线上出事故无法通过受审计回切拦截未升级设备；灰度比例无法从 10% 推进至 100% | 放弃 |
| 方案 B（推荐：Agent 主导本地控制面 + 云端 `r2-publish.yml` 全模式对齐 + 自动 R2 快照归档与按渠道清缓存） | 零客户端破坏复用 Manifest v2 与 `plugin-tiers.json`；本地与云端共用同一套渠道解耦、单调放量、R2 快照归档、远程验签止血回切与按渠道清缓存原语；所有云端输入约束下沉到可单测的 `r2-publish-plan.mjs` | 需维护云端规划器单测、按渠道清缓存与快照路径；线上 `stop-bleed` 仅拦未升级设备，仍需更高版本前向修复 | 零特权回环与模拟测试不替代真实 R2/CDN 实测，合入后须用已签名 `v2.0.44` 在隔离的 `beta` 渠道实跑 `publish 10%` 与 `rollout 100%` 并核验 `stable` 零改动 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若 `beta` 云端发布/放量/清缓存触碰 `releases/latest/*`、`plugins/dsh-index.json` 或 `stable` 清单，或 `stop-bleed` 无法从 `api/desktop/snapshots/<channel>/v<version>/` 拉取并验签历史快照，或 `r2-publish-plan.mjs` 放行 `publish`/`partial` 的 `dry_run` 或越权分支，则立即停止并修复设计。
- 最小实验：在隔离工作树中跑通 `r2-publish-plan.test.mjs`、`build-release-metadata.test.mjs`、`r2-dist-sync.test.mjs`（含 `snapshot-archive`、远程快照 `stop-bleed`、`verify --expected-rollout-percentage` 与 `--channel beta` 清缓存）、`release-ctl.test.mjs` 及 `prepush:check --strict-research`；合入 `main` 后用现行已签名 `2.0.44` 实跑两趟 `beta` 渠道工作流（`10%` -> `100%`）并对比 `stable` 基线字节一致性。
- 原创与许可证声明：全部新增脚本、测试、技能与文档均为本仓原创实现；未复制第三方源码或资产，仅借鉴上述 MIT 开源项目的工程模式与不变量设计。

## 回归验证

### 旧版 v1 快照渠道错配校验

- 输入范围：本地快照目录已存在有效 `stable.json`，模拟线上 `v2/stable.json` 返回版本 `2.0.44`、渠道 `stable`，而 `version-stable.json` 返回版本 `2.0.44`、渠道 `beta`。
- 性质：`captureLiveChannelSnapshot` 在 `v1` 存在 `channel` 字段时须校验与目标渠道一致，不匹配时拒绝落盘并保留原有有效快照。
- 属性用例：`app/scripts/release-ctl.test.mjs`
- 撤回后失败：在内存暂存撤回 `parsedV1?.channel !== undefined && parsedV1.channel !== channel` 判定后运行 `node --test --test-name-pattern="captureLiveChannelSnapshot clears stale" scripts/release-ctl.test.mjs`，退出码为 1，报 `AssertionError [ERR_ASSERTION]: Missing expected rejection`（预期 `/snapshot v1 version\/channel drift/`）。
- 恢复后通过：恢复代码后以同一命令重跑，退出码为 0，`v1` 渠道漂移被拦截且原有效快照保持不变。

### 审计日志损坏行号定位与部分执行恢复指引

- 输入范围：在 `audit/events.jsonl` 末尾追加非法 JSON 行后执行 `executePlan`；以及模拟 R2 上传成功但 `cf-purge-cache.mjs` 返回 HTTP `500` 后再次重放同一 `approvalHash`。
- 性质：`findExecutedApproval` 解析异常须带出 `events.jsonl:<行号>`；`partial-executed` 须在标记与渠道状态记录 `purgePending: true` 并在抛出错误与重放报错中给出手动执行 `node app/scripts/cf-purge-cache.mjs --version <ver>` 的恢复命令。
- 属性用例：`app/scripts/release-ctl.test.mjs`
- 撤回后失败：分别在内存撤回 `findExecutedApproval` 的行号包装和 `partial-executed` 重放报错里的 `recoveryCommand` 后运行定向用例，退出码均为 1：前者仅报原始 `SyntaxError`（预期 `/corrupted audit log entry in .*events\.jsonl:4/`），后者重放报错缺少恢复命令（预期同时含 `partial-executed` 与恢复命令）。
- 恢复后通过：恢复代码后运行同一命令均退出 0，`events.jsonl:4` 与 `partial-executed` 恢复指引均按预期输出。

### 共享 Cloudflare 接口地址守卫收紧与规范化

- 输入范围：含末尾斜杠的合法回环地址 `http://127.0.0.1:8080/client/v4/`，以及携带凭据、查询参数、片段或非 `/client/v4` 路径的覆盖地址，由 `cf-purge-cache.mjs` 统一导出并被 `r2-dist-sync.mjs` 复用。
- 性质：拒绝凭据、查询串、片段与非 `/client/v4` 路径，并将合法地址末尾斜杠规范化为 `origin/client/v4`。
- 属性用例：`app/scripts/r2-dist-sync.test.mjs`
- 撤回后失败：在内存暂存撤回 `cf-purge-cache.mjs` 中 `parsed.username || parsed.password || parsed.search || parsed.hash` 校验后运行 `node --test --test-name-pattern="rejects non-official non-loopback" scripts/r2-dist-sync.test.mjs`，退出码为 1，报 `AssertionError [ERR_ASSERTION]: Missing expected exception`（预期 `/credentials, query parameters, or fragments/`）。
- 恢复后通过：恢复代码后以同一命令重跑，退出码为 0，所有非法变体均被拦截且合法回环地址正常规范化。

## 旧标准变更

- `app/scripts/r2-dist-sync.test.mjs` :: `live subprocess upload beta, rollout, stop-bleed, and cf-purge-cache work against loopback mock Cloudflare`
  原断言检查 `rollout` 仅上传 `api/desktop/v2/stable.json.sig` 与 `stable.json`；本次新增 R2 自动快照归档，强化为断言先归档 `api/desktop/snapshots/stable/v2.0.45/stable.json.sig` 与 `stable.json`，再上传线上 `v2` 签名与清单，覆盖面严格增强。
- `app/scripts/release-ctl.test.mjs` :: `executePlan live lifecycle enforces single-use approvalHash replay protection and partial-failure semantics`
  原断言恢复命令仅含 `--version 2.0.45` 且 `rollout` 上传清单仅含线上 `v2` 两个键；本次清缓存支持 `--channel` 且 `rollout` 自动归档 R2 快照，强化为断言恢复命令带 `--channel stable` 且 `rollout` 先归档两个快照键再上传两个线上键，覆盖面严格增强。
