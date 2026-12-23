# 跨仓 Skill 共享知识内核 Phase 1 规格说明

- 目标：在 `omnimux-client` 与 `omnimux-gateway` 之间落地「单一共享知识内核 + 双端薄运行时外壳」工程机制（`kernel-checksums.json` + `verify-skill-kernel-sync.mjs`），并完成样板 A（`app-social-video` 客户端真源 → 网关 CLI 薄壳）与样板 B（G1 `replicate-viral-video` ↔ `recreate-viral-video` 合并对齐）。
- 关联文档：`plugins/docs/contracts/cross-repo-skill-governance.md`、`plugins/docs/contracts/cross-repo-skill-governance.json`

## 假设

1. 将 `app-social-video/references/01..04-*.md` 中的桌面专属工具绑定抽离至 `references/desktop-runtime-binding.md`，并将网关 `recreate-viral-video` 的五级证据等级、A/B/C/D 适配度分级与原创合规矩阵合入 `replicate-viral-video/references/kernel-methodology.md` 后，共享内核文件可在两仓保持 100% 字节/LF 规范化 SHA-256 一致，同时保持两端 `SKILL.md` 各自独立自洽、不产生跨宿主工具幻觉。
2. 在 `omnimux-gateway` 严格遵守无 `scripts/` 目录与 `codeExecutionCore: false` 红线，将零依赖校验脚本放于技能根目录（`validate-app-social-plan.mjs` 与 `validate-video-replication-plan.mjs`），并通过 `kernel-checksums.json` 的 `files.<logicalKey>.localPath` 映射消除路径差异。
3. 在 `omnimux-gateway/cli/src/lib/skill.js` 增量暴露可选 `canonical_id` / `replaced_by` 字段不会破坏任何现有 `manifest.json` 消费方与已装软链。

## 证伪方式

1. 若 `verify-skill-kernel-sync.mjs --against <peer-repo>` 在双仓任一方向检测到哈希漂移或文件键不一致，则同步校验无效。
2. 若 `verify-skill-quality.mjs`、`verify-skill-hygiene.mjs`、`app-social-video-skill.spec.js`、`verify-skill-kernel-sync.test.mjs` 或网关 `cli/test/skill-layout.test.js`、`cli/test/skill.test.js`、`cli/test/app-social-video-skill.test.js` 任一失败，则样板解耦或目录治理不达标。
3. 若隔离 `OMNIMUX_HOME` 下执行 `cli/src/bin.js skill install --user --profile all` 与 `skill status` 出现 `drifts > 0`、出现 `scripts/` 目录或未暴露 `canonical_id`，则 CLI 分发契约不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：更新公共治理契约 `plugins/docs/contracts/cross-repo-skill-governance.{md,json}`，新增跨仓内核哈希校验契约 `kernel-checksums.json` 与 `plugins/scripts/verify-skill-kernel-sync.mjs`，解耦 `app-social-video` 与 `replicate-viral-video` 共享方法论内核；不改变桌面运行时 RPC 协议，不引入任何新第三方依赖。

### 对标 1：本仓既有目录与预设生成守卫（omnimux-ai/omnimux-client）

- 来源：omnimux-ai/omnimux-client
- 固定版本：bd86a2065224136ff3e3578f790306b9250e072f
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/bd86a2065224136ff3e3578f790306b9250e072f/plugins/scripts/generate-preset-skills.mjs ; https://github.com/omnimux-ai/omnimux-client/blob/bd86a2065224136ff3e3578f790306b9250e072f/plugins/docs/contracts/cross-repo-skill-governance.md
- 证据等级：source-read
- 许可证核验：AGPL-3.0（公开主仓 LICENSE 已核对，本仓内原位扩展零外部复制）
- 借鉴点：延续零外部依赖、支持离线自校验（默认模式）与 `--write` 写入模式的确定性门禁脚本风格，并遵循 `cross-repo-skill-governance.md` 规定的三层架构。
- 不采用及原因：不强迫两仓将校验脚本放进同一相对目录，以免破坏网关业务技能禁止 `scripts/` 的硬约束。
- 反面样本或已知限制：当前仅覆盖 Phase 1 的 2 个样板内核（9 个文件）；G2–G9 存量重叠留待 Phase 2 分波次收口。

### 对标 2：omnimux-ai/omnimux-gateway（无 scripts 根校验脚本与薄运行时适配）

- 来源：omnimux-ai/omnimux-gateway
- 固定版本：317641bdf3f46373a68dcb4db19bf417830f585e
- 证据引用：https://github.com/omnimux-ai/omnimux-gateway/blob/317641bdf3f46373a68dcb4db19bf417830f585e/cli/test/skill-layout.test.js ; https://github.com/omnimux-ai/omnimux-gateway/blob/317641bdf3f46373a68dcb4db19bf417830f585e/cli/skill/recreate-viral-video/OMNIMUX.md ; https://github.com/omnimux-ai/omnimux-gateway/blob/317641bdf3f46373a68dcb4db19bf417830f585e/cli/skill/recreate-viral-video/prompts/fit-grading-guide.md
- 证据等级：source-read
- 许可证核验：AGPL-3.0（公开网关仓 LICENSE 已核对，仅对齐目录分层与整合双方方法论，无非兼容代码复制）
- 借鉴点：吸收 `recreate-viral-video` 既有的五级参考证据表、A/B/C/D 适配分级与原创合规矩阵，并沿用 `social-card/validate-social-deck.mjs` 的根目录零依赖脚本布局。
- 不采用及原因：不把 `omnimux-client` 桌面工具调用说明直接同步至网关，也不把 `omnimux-gateway` 的 `OMNIMUX.md` CLI 绑定带回桌面端。
- 反面样本或已知限制：外部用户已软链安装 `recreate-viral-video`，因此网关保留原 ID 并仅通过可选 `canonicalId: "replicate-viral-video"` 标明规范归属，避免升级断链。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 基于现状最小改动（在两仓各自手抄维护方法论正文） | 短期无需编写校验脚本 | 每次调整付费墙红线、投流判据或证据等级均需双仓手工复制，无漂移检测 | 任一仓单独更新规则后即出现双端标准分叉 | 放弃 |
| 方案 B（推荐方案：`kernel-checksums.json` + 双向 SHA-256 校验脚本 + 端侧薄外壳） | 离线 CI 各自独立通过，跨仓 `--against` 精准拦截任何字节漂移，保留双端工具天花板且零运行时拼接风险 | 需维护两份结构对称的零依赖校验脚本及对应 `localPath` 映射 | 若只改内核文件忘记 `--write` 或忘记同步对端仓，会触发 CI 阻断（符合预期 fail-closed） | 采用 |
| 方案 C（桌面端运行时直接安装网关技能包并外挂桌面工具手册） | 看似少维护一份外壳 `SKILL.md` | 触发指令冲突（网关声明不强制工具选择，桌面 `Agent.md` 规定 active Skill 优先）并破坏 `domains.js` 精确懒加载 | 模型在桌面端只吐文字分镜而不进画布与 Clip | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若任意内核文件在跨仓 `--against` 对账出现漂移、`app-social-video` 入口超过 140 行或 11 KB、网关业务技能出现 `scripts/` 目录，或既有测试与隔离 CLI 冒烟失败，则回到设计调整。
- 最小实验：在两仓各自隔离工作树运行 `verify-skill-kernel-sync.mjs --against <peer-wt>`（双向均验证 2 个共享内核对齐）、`verify-skill-hygiene.mjs`、`verify-skill-quality.mjs`、`verify-skill-bilingual.mjs`、`generate-featured-skills.mjs --check`、`generate-preset-skills.mjs --check`、客户端 `omnimux-market` 全量单测（含 `app-social-video-skill.spec.js`）、网关 `skill-layout.test.js` / `skill.test.js` / `app-social-video-skill.test.js`（19/19 通过），以及隔离 `OMNIMUX_HOME` CLI 安装与 `skill status` 冒烟（21 个技能、`drifts: 0`）。
- 原创与许可证声明：本阶段新增脚本、校验清单与解耦文档均为本仓原创编写；参考的 `omnimux-ai/omnimux-client` 与 `omnimux-ai/omnimux-gateway` 均为 `AGPL-3.0`，无第三方非兼容代码复制。

## 旧标准变更

- `plugins/plugins/omnimux-market/tests/e2e/app-social-video-skill.spec.js` :: `app-social-video: 技能包资产完备、长度合规、零中点与零外部泄露`
  - 原断言：`refFiles` 严格等于 `01` 至 `05` 共 5 份参考文档。
  - 变更理由：Phase 1 样板 A 将 `01..04` 中的桌面专属工具绑定抽离至新增的 `references/desktop-runtime-binding.md`，使 `01..04` 成为宿主无关纯方法论内核供跨仓复用。
  - 新期望证据：断言 `refFiles` 精确等于包含 `desktop-runtime-binding.md` 在内的 6 份文档，同时保留对全部 6 份文档的零中点、零外部泄露与工具真源校验。
