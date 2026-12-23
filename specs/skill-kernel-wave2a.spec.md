# 跨仓 Skill 共享知识内核 Phase 2 Wave 2A 规格说明

- 目标：收敛 G2 至 G9 剩余 8 组跨仓重叠技能（保留全部既有目录 slug 不变，通过宿主无关共享方法论内核 + SHA-256 对账 + `canonicalId` / `replacedBy` 元数据平滑对齐），补齐双仓 `verify-skill-kernel-sync.mjs` 的 `localRoot` 白名单与路径/schema 加固，收口 Phase 1 非阻断文档/路径跟进项，并将 `omnimux-ecom-platform-rules` 与 1D 调研证据方法论反哺 `omnimux-gateway/cli/skill/omnimux-research/references/`。
- 关联文档：`plugins/docs/contracts/cross-repo-skill-governance.md`、`plugins/docs/contracts/cross-repo-skill-governance.json`

## 假设

1. 将客户端 `plugins/omnimux-market/skills/` 目录下的 `omnimux-ecom-video-script`、`omnimux-ecom-visual-qa`、`omnimux-ecom-platform-rules` 通过受控白名单 `localRoot: "skills"` 纳入 `kernel-checksums.json`，可在不搬迁既有插件目录、不破坏注册表引用的前提下实现跨仓 SHA-256 对账。
2. 对 G2 至 G9 保留双端现有 slug（避免破坏桌面 Golden E2E、市场目录与外部 CLI 已装软链），仅用共享 `references/kernel-methodology.md` 与 `canonicalId` / `replacedBy` 元数据收口方法论真源与路由指向，可实现零断链收敛。
3. 把 `app-social-video/references/03-modular-hooks-and-carousel-spec.md` 中的校验脚本路径改为宿主无关表述后，桌面端与 CLI 各自仍可由入口 `SKILL.md` 准确指向对应脚本位置，同时保持双仓文件逐字节一致。

## 证伪方式

1. 若 `verify-skill-kernel-sync.mjs --against <peer-repo>` 在双仓任一方向未报告 `OK (10 shared kernel(s) aligned)`，则跨仓同步未达成。
2. 若客户端 `verify-skill-hygiene.mjs`、`verify-skill-quality.mjs`、`verify-tracked-media.mjs` 或 `verify-skill-kernel-sync.test.mjs` 失败，则共享内核引入了未注册工具词、断链、中点、二进制资产或校验缺口。
3. 若网关 `cli/test/skill-layout.test.js`、`cli/test/skill.test.js`、`cli/test/verify-skill-kernel-sync.test.js` 或隔离 `OMNIMUX_HOME` CLI 冒烟未通过，则网关目录治理或元数据契约被破坏。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：更新公共治理契约 `plugins/docs/contracts/cross-repo-skill-governance.{md,json}` 与 `plugins/plugins/omnimux-market/catalog/kernel-checksums.json`（2 -> 10 个共享内核），扩展 `plugins/scripts/verify-skill-kernel-sync.mjs` 的 `localRoot` 白名单与路径边界精度；不改变桌面运行时 RPC 协议，不修改预设货架（保持 38 项），不新增任何二进制媒体或第三方依赖。

### 对标 1：本仓 Phase 1 共享内核与门禁实现（omnimux-ai/omnimux-client）

- 来源：omnimux-ai/omnimux-client
- 固定版本：277740ce684894a19a45afa89a5e77275b992c6d
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/277740ce684894a19a45afa89a5e77275b992c6d/plugins/scripts/verify-skill-kernel-sync.mjs ; https://github.com/omnimux-ai/omnimux-client/blob/277740ce684894a19a45afa89a5e77275b992c6d/plugins/plugins/omnimux-market/catalog/kernel-checksums.json
- 证据等级：source-read
- 许可证核验：AGPL-3.0（公开主仓 LICENSE 已核对，本仓内原位扩展零外部复制）
- 借鉴点：沿用 Phase 1 经评审加固的 `assertSafeSlug`、`resolveSafeKernelFile`、`lstatSync().isFile()` 与 `failedKernels` 短路设计，仅增补受控 `ALLOWED_LOCAL_ROOTS` 白名单与 `rel === '..' || rel.startsWith('..' + path.sep)` 精度修正。
- 不采用及原因：不把 `localRoot` 开放为任意相对路径，避免扩大 `kernel-checksums.json` 的文件系统读取范围。
- 反面样本或已知限制：当前仅收敛 G2 至 G9 与合规规则内核；网关 5 个视觉内核移植留待 Wave 2B。

### 对标 2：omnimux-ai/omnimux-gateway（平铺技能目录与可选别名元数据）

- 来源：omnimux-ai/omnimux-gateway
- 固定版本：c75fdd2ee815707ee752fa03a2c8ea428f4bd327
- 证据引用：https://github.com/omnimux-ai/omnimux-gateway/blob/c75fdd2ee815707ee752fa03a2c8ea428f4bd327/cli/skill/manifest.json ; https://github.com/omnimux-ai/omnimux-gateway/blob/c75fdd2ee815707ee752fa03a2c8ea428f4bd327/cli/scripts/verify-skill-kernel-sync.mjs ; https://github.com/omnimux-ai/omnimux-gateway/blob/c75fdd2ee815707ee752fa03a2c8ea428f4bd327/cli/skill/video-prompt-generation/docs/prompt-design.md
- 证据等级：source-read
- 许可证核验：AGPL-3.0（公开网关仓 LICENSE 已核对，仅对齐目录分层与蒸馏双方方法论，无非兼容代码复制）
- 借鉴点：以 `video-prompt-generation` 作为 G6 网关主源并反向同步至客户端 `cinematic-motion-language`，复用 `manifest.json` 的 `canonicalId` 与 `replacedBy`（如 `video-storyboard` -> `video-storyboard-planning`）。
- 不采用及原因：不在 Wave 2A 删除任何存量技能目录，避免破坏 `market-lifecycle.spec.ts`、`catalog-provider.test.js` 及外部 CLI 用户已有软链。
- 反面样本或已知限制：兼容保留的旧 slug 仍出现在目录中，需通过路由提示和 `canonical_id` / `replaced_by` 字段明确规范主源。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 基于现状最小改动（仅保留 Phase 1 两个样板，G2 至 G9 各自双仓独立演进） | 无需新增 8 份内核文档与 `localRoot` 支持 | 8 组高重叠技能继续双轨维护，语速表、合规红线与 9 图标准持续漂移 | 任一端修改禁用词或口播语速后另一端无法感知 | 放弃 |
| 方案 B（推荐方案：保留全部既有 slug，新增 8 份宿主无关共享内核 + `localRoot` 白名单 + `canonicalId` / `replacedBy`） | 零断链兼容现有 E2E 与外部 CLI，10 个核心共享内核通过双向 SHA-256 机检防漂移，同时反哺 `omnimux-research` 平台规则与调研判据 | 需维护双仓对称 `kernel-checksums.json` 与各自薄外壳引用 | 若仅改一侧内核未同步或误配非法 `localRoot`，CI 离线/对账校验立即失败 | 采用 |
| 方案 C（物理删除旧 slug 并全面重定向） | 目录数量表面更少 | 破坏桌面 Golden E2E（`cinematic-motion-language`）、精选快照、历史会话与外部 CLI 软链 | 升级后既有用户软链悬空失效 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若双向 `verify-skill-kernel-sync.mjs --against` 未报 10 个共享内核对齐、客户端新增未注册工具引用/断链/中点/二进制媒体、或网关目录测试与隔离 CLI 冒烟任一失败，则停止合并并回修。
- 最小实验：双仓各自运行 `verify-skill-kernel-sync.mjs --write` 与 `--against`（10 个共享内核对齐）；客户端运行 `build:all`、`bundle-lock.mjs --check`、`workspace-check.mjs --check`、`verify-tracked-media.mjs`、`verify-skill-hygiene.mjs`、`verify-skill-quality.mjs`、`verify-skill-bilingual.mjs`、`generate-preset-skills.mjs --check`、`generate-featured-skills.mjs --check`、`verify-decision-research.mjs` 与相关 `node --test`；网关运行 `build-embedded-skills.mjs --check`、`skill-layout.test.js`、`skill.test.js`、`app-social-video-skill.test.js`、`verify-skill-kernel-sync.test.js` 及隔离 `OMNIMUX_HOME` CLI 冒烟（21 项、`drifts: 0`、`video-storyboard.replaced_by: "video-storyboard-planning"`）。
- 原创与许可证声明：本波次新增共享方法论文档、校验脚本扩展与测试用例均为本仓原创编写；对标的 `omnimux-ai/omnimux-client` 与 `omnimux-ai/omnimux-gateway` 均为 `AGPL-3.0`，无第三方非兼容代码复制。
