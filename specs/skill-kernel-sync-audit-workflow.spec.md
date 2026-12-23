# 跨仓 Skill 共享内核定时漂移巡检 Workflow 规格说明

- 目标：在 `omnimux-client` 增加每日定时与手动触发的 `.github/workflows/skill-kernel-sync-audit.yml` 及零依赖执行脚本 `plugins/scripts/audit-skill-kernel-drift.mjs`，对 `omnimux-client` 与 `omnimux-gateway` 的 15 个共享知识内核（43 份纯文本文件）执行双向 `--against` SHA-256 巡检，检出漂移时维护唯一开放 `skill-kernel-drift` 告警 Issue 并在恢复对齐后自动关闭，避免双仓 PR 互锁。
- 关联文档：`plugins/docs/contracts/cross-repo-skill-governance.md`、`.github/workflows/lessons-review-digest.yml`

## 假设

1. 两个仓库均为公开仓，无需额外 PAT；Workflow 使用 `actions/checkout`（`persist-credentials: false`）按只读方式检出 `omnimux-ai/omnimux-gateway`。
2. 该巡检不挂接 `pull_request` 或 `merge_group`，以免跨仓同步必须拆成双 PR 时产生互锁死循环；单仓离线 SHA-256 自校验仍由两仓主 PR CI 强制执行。
3. 巡检报告与自动建单内容经路径脱敏且不含 `U+00B7` 中点字符。

## 证伪方式

1. 若 `audit-skill-kernel-drift.mjs` 在对齐仓库上误报失败，或在任一侧篡改/缺失校验脚本时未 fail-closed 退出非零，则脚本实现不合格。
2. 若 Workflow YAML 含未固定 SHA 的 action、将 `${{ inputs.* }}` 直接插值进 `run:`、误挂 `pull_request`/`merge_group`、或未通过 `verify-governance-registry.test.mjs` 与 `test:gates`，则门禁不达标。
3. 若合入后在 `main` 触发 `workflow_dispatch`（`open_issue=false`）未能完整跑通双向 `--against` 并以 `success` 收尾，则真实 CI 运行未闭环。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：新增 `.github/workflows/skill-kernel-sync-audit.yml`、`plugins/scripts/audit-skill-kernel-drift.mjs` 与 `audit-skill-kernel-drift.test.mjs`，接入 `plugins/package.json` `test:gates` 与 `plugins/scripts/governance-manifest.json`（将 `verify-skill-kernel-sync.mjs` 升入 `ciRequired`），并更新 `plugins/docs/contracts/cross-repo-skill-governance.md` 第 1 节说明；不修改业务插件源码、`app/` 或 `omnimux-gateway`。

### 对标 1：本仓定时单 Issue 巡检模式（omnimux-ai/omnimux-client）

- 来源：omnimux-ai/omnimux-client
- 固定版本：df4f5190826850138f0a8300b1a5ec95872f4454
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/df4f5190826850138f0a8300b1a5ec95872f4454/.github/workflows/lessons-review-digest.yml ; https://github.com/omnimux-ai/omnimux-client/blob/df4f5190826850138f0a8300b1a5ec95872f4454/plugins/scripts/verify-skill-kernel-sync.mjs
- 证据等级：source-read
- 许可证核验：AGPL-3.0（公开主仓 LICENSE 已核对，本仓既有工作流模式原位复用）
- 借鉴点：复用 `schedule` + `workflow_dispatch`、`permissions: contents read / issues write`、单开放 Issue 幂等 upsert 及 `GITHUB_STEP_SUMMARY` 汇报结构，并按 `ci.yml` 惯例将 `actions/checkout` 与 `actions/setup-node` 固定为 40 位 commit SHA。
- 不采用及原因：不沿用 `lessons-review-digest.yml` 中的浮动 `@v4` 标签，且增加恢复对齐后自动关闭 Issue 步骤减少人工清扫负担。
- 反面样本或已知限制：定时巡检存在最长约 24 小时发现窗口，如需即时核查可手动触发 `workflow_dispatch`。

### 对标 2：对端网关跨仓校验入口（omnimux-ai/omnimux-gateway）

- 来源：omnimux-ai/omnimux-gateway
- 固定版本：a9bdd5254303a8b64a5f1e96745179544624648b
- 证据引用：https://github.com/omnimux-ai/omnimux-gateway/blob/a9bdd5254303a8b64a5f1e96745179544624648b/cli/scripts/verify-skill-kernel-sync.mjs
- 证据等级：source-read
- 许可证核验：AGPL-3.0（公开网关仓 LICENSE 已核对，仅通过只读检出调用其既有 CLI 校验脚本）
- 借鉴点：双向调用各自校验脚本（客户端进程内调用 `verifyAgainstPeer`，对端以 `spawnSync` 无 shell 模式调用 `cli/scripts/verify-skill-kernel-sync.mjs --against`），覆盖两侧 manifest schema 与路径安全校验。
- 不采用及原因：不在客户端复制网关校验脚本，也不在网关再建一份镜像定时 Workflow 产生双份重复告警 Issue。
- 反面样本或已知限制：若对端分支移除 `cli/scripts/verify-skill-kernel-sync.mjs`，本脚本按 fail-closed 判漂移并报错。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 现状（仅双仓各自离线校验，跨仓 `--against` 全靠人工） | 零新 Workflow 维护成本 | 若有人只改单仓共享内核并跑 `--write`，双仓可长期静默漂移 | 两仓离线校验均绿但内核内容实际不一致 | 放弃 |
| 在 `pull_request` / `merge_group` 强制运行 `--against` | 合并前实时阻断漂移 | 双仓独立 PR 无法原子合入，第一仓合并前必然被阻断导致互锁 | 任一跨仓同步 PR 组都无法按正常队列合并 | 放弃 |
| 每日定时 + 手动触发巡检（单开放 Issue upsert 与恢复自动关闭） | 零互锁、免额外 PAT、免 `pnpm install`、秒级检出漂移并自动收口 | 最长 24 小时延迟窗口 | 需依赖 GitHub Actions 定时调度正常运行 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若单测未拦截漂移/缺失脚本、`verify-governance-registry.test.mjs` 或 `test:gates` 失败、PR 必需检查未通过，或合入后 `workflow_dispatch` 实跑未通过，则回修后再交付。
- 最小实验：本地运行 `audit-skill-kernel-drift.mjs --gateway <peer>` 对齐核验、`audit-skill-kernel-drift.test.mjs`（含对齐、漂移、`--no-fail`、缺失脚本与 YAML 安全元门禁）、`verify-governance-registry.test.mjs`、`corepack pnpm --dir plugins run test:gates`；合入后在 `main` 触发 `workflow_dispatch`（`open_issue=false`）确认双向对齐通过。
- 原创与许可证声明：本任务新增脚本、工作流、测试与文档均为本仓原创编写，无外部代码或非兼容许可引入。
