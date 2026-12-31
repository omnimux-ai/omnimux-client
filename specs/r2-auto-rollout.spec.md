# 云端正式渠道自动灰度推进（10% → 30% → 100%）

关联工单：#1710

## 假设

如果由无常驻进程的 GitHub Actions 定时工作流每小时执行一次只读评估，并同时校验发布清单签名、三端产物可达性、`stop-bleed` 止血锁定标记、开放 `release-blocker` 工单、权威安装包冒烟结果、当前阶段驻留时长（`10% → 30%` 需满 12 小时，`30% → 100%` 需满 12 小时）以及北京时间白天放量窗口（09:00 至 22:00），就可以在零本机依赖前提下安全完成正式渠道的三段式单调推进；一旦任一健康条件未满足或出现止血回滚记录，系统自动停在当前比例并输出可操作警告，不会向全量用户误推故障版本。

## 证伪方式

以下任一结果出现即证伪当前设计，需停用自动推进并修改实现：

1. 在已处于 `30%` 的清单上忽略 `rollout.stageUpdatedAt` 而直接沿用 `publishedAt`，导致未满 12 小时就提前扩量到 `100%`。
2. 在人工执行 `stop-bleed` 回切后，下一次定时运行未读取 `api/desktop/rollout-state/<channel>.json` 或读取失败时放行，导致坏版本再次自动扩量。
3. `r2-auto-rollout.yml` 与 `r2-publish.yml` 并发执行同一个线上渠道写入，引发清单与签名错配或覆盖止血回滚。
4. 在 `09:00–22:00 Asia/Shanghai` 窗口之外、存在开放 `release-blocker` 工单、签名失效、或权威冒烟失败/缺失时仍返回 `promote`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：为 `dl.omnimux.ai` 的 `stable` 桌面分发渠道提供 24 小时云端无人值守的 `10% → 30% → 100%` 单调放量控制，不改动桌面端签名校验与客户端更新器协议，不引入自动降级或自动回滚动作，以单测、本地回环子进程测试以及云端 `dry_run=true` 演练全绿为验收标准。

### 对标 1：Argo Rollouts

- 来源：argoproj/argo-rollouts
- 固定版本：v1.11.0（https://github.com/argoproj/argo-rollouts/releases/tag/v1.11.0）
- 证据引用：pkg/apis/rollouts/v1alpha1/types.go:658-676（`CanaryStep` 定义 `SetWeight`、`Pause`、`Analysis` 组合步进）
- 证据等级：source-read
- 许可证核验：Apache-2.0（仅借鉴状态机原则，原创实现，未复制代码）
- 借鉴点：显式离散权重台阶（`10 → 30 → 100`）、每一步独立驻留时长等待、放量前执行内联健康分析、任一分析未通过即暂停推进。
- 不采用及原因：不引入 Kubernetes Controller、CRD 与 Prometheus 基础设施；OmniMux 桌面分发面向 Cloudflare R2 静态签名清单，采用无常驻进程的 GitHub Actions 定时控制器更简单且易于审计。
- 反面样本或已知限制：当前缺少桌面客户端云端崩溃率实时上报，仅靠静态校验与 CI 冒烟探针无法拦截只在特定用户设备爆发的隐性故障；须配合人工暂停变量与 `release-blocker` 工单熔断兜底。

### 对标 2：Flux Flagger

- 来源：fluxcd/flagger
- 固定版本：v1.45.0（https://github.com/fluxcd/flagger/releases/tag/v1.45.0）
- 证据引用：pkg/apis/flagger/v1beta1/canary.go:258-283（`CanaryAnalysis` 定义 `Interval`、`MaxWeight`、`StepWeight` 周期评估循环与终态阻断语义）
- 证据等级：source-read
- 许可证核验：Apache-2.0（仅借鉴周期只读评估与阻断锁死语义，原创实现，未复制代码）
- 借鉴点：按固定周期（每小时）只读评估健康条件，不达标时进入阻断态；进入止血回滚终态后持久化锁死，仅当发布更高版本覆盖后才自动复位，避免在同一故障版本上重复重试推量。
- 不采用及原因：不采用自动回滚；桌面端协议明确禁止自动降级且线上回切需要人工写明原因与审计留痕，因此自动化只做安全刹车（`hold` 或 `blocked`），`stop-bleed` 保持人工显式触发。
- 反面样本或已知限制：周期轮询依赖准确的阶段进入时间记录；若回滚后未单独持久化停机标记，定时任务可能误把旧快照重新推进。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（现状基线：全人工触发 `r2-publish.yml rollout`） | 零新增工作流，人工最终拍板 | 需人工定时盯盘，易遗忘或延误扩量节奏 | 发布者休眠或繁忙时 `stable` 长期滞留 10% | 放弃 |
| 方案 B（本机定时 Agent 自动化任务） | 不改代码仓，可顺带读本机体验哨兵 | 依赖本机开机在线，且需向本机无人值守会话授予生产写权限 | 笔记本合盖休眠时错过窗口，本机凭据风险面增大 | 放弃 |
| 方案 C（云端 GitHub Actions 定时推进与纯函数安全闸门） | 24 小时云端运行，秘钥签名与 CDN 校验全在云端闭环，规则可单测审计 | 需维护 R2 止血锁定标记与共享并发锁 | 缺乏端侧崩溃率回传时仍依赖 `release-blocker` 工单和暂停开关补位 | 采用 |

### 证伪条件与最小验证

- 推翻条件：出现跨阶段早跳（如 `30%` 未满 12 小时跳到 `100%`）、止血锁定后仍触发 `promote`、或权威冒烟缺失/失败时未阻断，即判定设计失效并暂停 `OMNIMUX_AUTO_ROLLOUT_PAUSED=true`。
- 最小实验：先以纯函数单测覆盖全部 8 道闸门与边界时区（`08:59`/`09:00`/`21:59`/`22:00 Asia/Shanghai`），再以本地回环 Mock HTTP 服务跑通真实子进程 CLI 与 `r2-dist-sync.mjs` 的 `rollout`/`stop-bleed`/`upload` 闭环，最后在合并后对线上 `dl.omnimux.ai` 的 `v2.0.45` 执行一次只读 `dry_run=true` 工作流验证。
- 原创与许可证声明：全部代码与工作流配置均为本仓原创实现，未复制任何第三方源代码或资源文件。
- 已知过渡边界：`main` 分支定时冒烟回退限定 48 小时新鲜度窗口，超期视为失效并阻断；若某历史版本在本机制上线前已手动处于 `30%` 且缺失 `rollout.stageUpdatedAt`，首次评估会回退使用 `publishedAt`（当前线上 `v2.0.45` 处于 `10%`，升至 `30%` 时会自动写入 `stageUpdatedAt`）。

## 旧标准变更

- `app/scripts/r2-dist-sync.test.mjs` :: `live subprocess upload beta, rollout, stop-bleed, and cf-purge-cache work against loopback mock Cloudflare`
  - 原断言：`stop-bleed` 上传对象列表仅包含 `.sig`、`stable.json` 与 `version-stable.json` 三项；按渠道及全量清理缓存未包含 `api/desktop/rollout-state/<channel>.json`；`rollout` 未校验 `rollout.stageUpdatedAt`。
  - 必须改的理由：自动灰度推进引入持久化止血锁定文件 `api/desktop/rollout-state/<channel>.json`（`stop-bleed` 须**最先**写入 `halted: true` 保证部分失败仍 fail-closed）以及 `rollout.stageUpdatedAt` 阶段驻留时间戳，且 CDN 清缓存必须覆盖该状态文件。
  - 新期望证据：严格断言 `uploadLog` 按 `[rollout-state, .sig, v2, v1]` 顺序上传且 `halted === true`；断言同比例 `rollout` 不改动 `stageUpdatedAt`；断言 `cf-purge-cache` 同时覆盖 `beta`/`stable`/`next` 止血状态 URL；单测与回环子进程测试全部通过。
- `app/scripts/release-ctl.test.mjs` :: `executePlan live lifecycle enforces single-use approvalHash replay protection and partial-failure semantics`
  - 原断言：`stop-bleed` 上传对象列表仅包含 `.sig`、`stable.json` 与 `version-stable.json` 三项。
  - 必须改的理由：`r2-dist-sync.mjs` 的 `stop-bleed` 契约新增优先写入 `api/desktop/rollout-state/<channel>.json`（`halted: true`），确保部分上传失败时自动推进仍保持锁定。
  - 新期望证据：严格断言 `uploadLog` 顺序为 `[api/desktop/rollout-state/stable.json, api/desktop/v2/stable.json.sig, api/desktop/v2/stable.json, api/desktop/version-stable.json]`，且校验 `halted: true`、`rolledBackFrom: '2.0.45'` 与 `rolledBackTo: '2.0.44'`。
