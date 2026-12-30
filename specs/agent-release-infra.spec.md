# Agent 主导的本地桌面端发布控制面与解耦更新基建

关联工单：#1553

## 假设

如果把更新渠道与版本号解耦（允许同一份正式签名 `x.y.z` 产物先晋升 `beta` 验证、再晋升 `stable` 且不改写官网 `releases/latest/*`），补齐同版本单调放量与受审计的紧急清单止血回切守卫，并用零特权本地回环演练与不可变候选账本（`release-ctl`）统一收口，Agent 就能在无管理员权限、无生产凭据的隔离工作树内确定性地完成发布前校验、演练、方案生成与审批卡产出，避免半成品或未验证更新直接推送给全部桌面用户。

## 证伪方式

在独立工作树中运行 `yarn test:release-guards`、`corepack pnpm release:drill --json`、`corepack pnpm release:ctl status --json` 与 `corepack pnpm prepush:check --strict-research`；若以下任一断言失败，即证伪当前设计：① 普通 `x.y.z` 产物无法生成并通过 `beta` 清单校验或误改写 `releases/latest/*`；② `rollout` 放行了 `30 -> 10` 回退或哈希漂移；③ `stop-bleed` 放行了缺原因、预期线上版本不匹配、产物不可达或已升级用户被降级；④ 零特权回环演练无法使用真实 `omnimux-updater` 模块拦截篡改签名或篡改安装包。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow, architecture
- 决策边界：将 DSH 官方整包锁版、模块分层、一次打包多渠道晋升、单调放量与紧急止血回切方法论沉淀为本地 Agent 主导基建，复用现有 `beta` + `stable` 双渠道与自研 Manifest v2 + Ed25519 更新器；不修改桌面客户端运行时代码、不修改云端发布工作流、不执行真实生产发布，验收标准为全部发布守卫单测、7 项零特权回环演练与 `prepush:check --strict-research` 全部通过。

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
| 方案 B（推荐：Agent 主导本地发布控制面 + 渠道/放量解耦 + 零特权演练） | 零客户端破坏复用 Manifest v2 与 `plugin-tiers.json`；脚本层支持渠道解耦、单调放量与受审计止血回切；`release-ctl` + `release-loopback-drill` 提供机器可读状态机与审批哈希 | 本地脚本层需维护候选账本、计划快照与单元测试，暂不包含云端工作流自动对齐（拆入后续批次） | 零特权回环演练不覆盖真实系统公证、安装器覆盖与线上 CDN 缓存刷新，正式放量前仍须保留测试渠道实装验证 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若既有桌面更新单测依赖“拒绝普通 `x.y.z` 走 `beta` 清单”，或 Node 24 无法直接导入 `omnimux-updater/manifest.ts` 与 `downloader.ts` 执行回环演练，或 `r2-dist-sync.mjs` 的 `beta` 晋升路径误改动 `releases/latest/*` 别名，则立即停止并回退重设计。
- 最小实验：在隔离工作树中先跑通 `app/scripts/release-loopback-drill.mjs --json` 对接真实 `omnimux-updater` 模块验证 7 项端到端场景，再运行 `app/scripts/release-ctl.test.mjs` 验证不可变候选账本与 `approvalHash` 审批门禁，最后运行 `corepack pnpm prepush:check --strict-research`。
- 原创与许可证声明：全部新增脚本、测试、技能与文档均为本仓原创实现；未复制第三方源码或资产，仅借鉴上述 MIT 开源项目的工程模式与不变量设计。
