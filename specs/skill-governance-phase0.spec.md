# 跨仓 Skill 资产分层治理 Phase 0 规格说明

- 目标：收敛 `omnimux-client` 内部 `omni-agent` / `tiktok-agent` 预设货架双轨真源，固化 77 项跨仓四象限登记表，补齐 5 款已随包高价值技能默认可见性，并下线冗余目录外范本 `ugc-unboxing-hook`。
- 关联文档：`plugins/docs/contracts/cross-repo-skill-governance.md`、`plugins/docs/contracts/cross-repo-skill-governance.json`

## 假设

1. 预设货架列表（`presets/omni-agent/skills.json` 与 `catalog/preset-skills.json` 中 `omni-agent` / `tiktok-agent`）改为由 `presets/omni-agent/preset-shelf.json` 经零依赖 `plugins/scripts/generate-preset-skills.mjs` 确定性生成后，不再出现「进入 `catalog/index.json` 但默认 Skill 选择器看不到」的漂移。
2. 补齐 `app-social-video`、`ugc-ad-replicate`、`viral-slideshow-replicate`、`short-drama-selling`、`clip-craft` 共 5 款随包技能到默认预设（总数 `33 -> 38`），并同步补充 `domains.js` 中缺失的 `ugc-ad-replicate`、`viral-slideshow-replicate`、`short-drama-selling` 按需激活工具域，不会破坏 360px / 380px 选择器无截断几何或 `activation.test.js` 全量映射断言。
3. 目录外历史范本 `ugc-unboxing-hook` 仅被 `catalog/bundled-skills.json` 与 `catalog-provider.test.js` 引用，无业务入口依赖；下线后改由 `bggg-data-amazon` 与 `hypit-setup` 验证 `bundled-skills.json` 解析路径，测试覆盖率不降低。

## 证伪方式

1. 若 `node plugins/scripts/generate-preset-skills.mjs --check` 退出非 `0`，或 `generate-preset-skills.test.mjs` 无法拦截重复 slug、缺 `SKILL.md`、静态 `installed` 字段，则生成器判定无效。
2. 若 `skill-picker-compact-taxonomy.e2e.spec.js` 在 `360px` 或 `380px` 下检测到任何标题/描述截断或 Tab 溢出，则新补齐技能的短描述必须压缩至完全不截断。
3. 若 `verify-skill-hygiene.mjs`、`verify-skill-quality.mjs`、`verify-skill-bilingual.mjs`、`activation.test.js`、`catalog-provider.test.js`、`preset-skill-lookup.test.js` 或 `workspace-check.mjs --check` 任一失败，须先修复再推进合并。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：新建跨仓 Skill 治理公共契约（`plugins/docs/contracts/cross-repo-skill-governance.{md,json}`）、预设货架单源生成器（`plugins/scripts/generate-preset-skills.mjs`）、下线目录外重复范本 `ugc-unboxing-hook` 并补齐 `domains.js` 缺失的工具域映射；不改变运行时跨包 RPC 协议，不引入任何新第三方依赖。

### 对标 1：本仓既有精选快照生成器（generate-featured-skills.mjs）

- 来源：omnimux-ai/omnimux-client
- 固定版本：84075c3133fb2026a8607e5c5a47899185186b5e
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/84075c3133fb2026a8607e5c5a47899185186b5e/plugins/scripts/generate-featured-skills.mjs ; https://github.com/omnimux-ai/omnimux-client/blob/84075c3133fb2026a8607e5c5a47899185186b5e/plugins/scripts/verify-skill-hygiene.mjs
- 证据等级：source-read
- 许可证核验：AGPL-3.0（公开主仓 LICENSE 已核对，本仓内原位复用零外部复制）
- 借鉴点：复用零外部依赖的 `--check` 校验范式与纯函数构建器，保证无 `node_modules` 环境下 CI 门禁可直接校验生成产物字节一致性。
- 不采用及原因：不把 `preset-skills.json` 与 `featured-skills.json` 合并为单文件，因为前者服务于预设私域货架分类（4 分类 + 38 项），后者服务于广场/灵感页推荐快照（6 场景 + 40 项）。
- 反面样本或已知限制：当前 `preset-skills.json` 仍保留 9 个历史/专家预设键；本阶段仅接管 `omni-agent` 与 `tiktok-agent` 两段，避免一次性扩面改动无关预设。

### 对标 2：omnimux-ai/omnimux-gateway（CLI 技能布局与嵌入清单生成）

- 来源：omnimux-ai/omnimux-gateway
- 固定版本：317641bdf3f46373a68dcb4db19bf417830f585e
- 证据引用：https://github.com/omnimux-ai/omnimux-gateway/blob/317641bdf3f46373a68dcb4db19bf417830f585e/cli/skill/manifest.json ; https://github.com/omnimux-ai/omnimux-gateway/blob/317641bdf3f46373a68dcb4db19bf417830f585e/cli/scripts/build-embedded-skills.mjs ; https://github.com/omnimux-ai/omnimux-gateway/blob/317641bdf3f46373a68dcb4db19bf417830f585e/cli/skill/recreate-viral-video/PUBLICATION-GOVERNANCE.md
- 证据等级：source-read
- 许可证核验：AGPL-3.0（公开网关仓 LICENSE 已核对，仅参考其清单生成与目录分层模式，无跨仓直接复制代码）
- 借鉴点：借鉴其「单真源清单 + 生成器 `--check` 守卫 + `SKILL.md` 与运行时适配层分离」的分层治理结构，以及公开业务技能禁止包含 `scripts/` 目录、保持 `codeExecutionCore: false` 的边界约束，写入跨仓治理契约文档。
- 不采用及原因：不在桌面端照搬外部 CLI 宿主安装逻辑，也不采用运行时让模型将网关通用技能与桌面工具手册自由拼接的方案，避免指令冲突与工具域失灵。
- 反面样本或已知限制：网关业务技能与客户端目录存在 9 组历史重叠命名（如 `recreate-viral-video` 与 `replicate-viral-video`），必须通过 Phase 1 与 Phase 2 的内核共享与别名过渡逐组收口。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 基于现状最小改动（手工同步两份 JSON 补齐 5 款技能） | 改动行数最少，不新增生成脚本 | 每次新增技能仍需手工同步 `presets/omni-agent/skills.json` 与 `catalog/preset-skills.json` 且无字节一致校验，已实际发生 `ecommerce-image` 描述漂移与 4 款新技能漏同步 | 下次新增技能会再次出现「市场有、预设选择器没有」 | 放弃 |
| 方案 B（推荐方案：`preset-shelf.json` + 确定性生成器 + CI `--check` + 四象限治理登记） | 一次声明双份生成、自动拦截空壳/重名/静态 `installed` 与漂移、零外部依赖，同时明确跨仓 77 项归属与 10 项 Headless 边界 | 需将既有硬编码 `33` 断言更新为 `38` 并为新增条目维持 360px 窄屏短描述预算 | 若短描述过长会在 360px 窄屏面板产生省略号，需通过 E2E 几何回归验证 | 采用 |
| 方案 C（桌面端运行时组合安装网关通用技能 + 桌面工具技能） | 表面上只维护一套通用技能正文 | 网关 `SKILL.md` 明文声明不强制 workflow/工具选择，与桌面 `Agent.md`「active Skill 优先」规则冲突，且破坏 `domains.js` 精确懒加载与 0-Token 预算 | 模型执行网关通用技能后停在文字分镜而不进画布与 Clip，长期催生隐形覆写胶水层 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若生成器破坏 `preset-skills.json` 中其余 9 个无关预设键字节内容、`360px`/`380px` 技能选择器出现任何标题或描述截断、或 `domains.js` 缺失任意新预设技能工具域映射，则回到方案设计调整。
- 最小实验：在隔离工作树运行 `generate-preset-skills.mjs --check`、`generate-featured-skills.mjs --check`、`verify-skill-hygiene.mjs`、`verify-skill-quality.mjs`、`verify-skill-bilingual.mjs`、`workspace-check.mjs --check` 及 `node --test`（含 `generate-preset-skills.test.mjs`、`verify-skill-hygiene.test.mjs`、`verify-skill-quality.test.mjs`、`verify-governance-registry.test.mjs`、`preset-skill-lookup.test.js`、`skill-picker-logic.test.js`、`catalog-provider.test.js`、`activation.test.js`、`skill-picker-compact-taxonomy.e2e.spec.js`），全套通过且 `360px`/`380px` 下 38 项标题和描述零截断，同时自动消除 `ecommerce-image` 与 `social-caption` 既有描述漂移。
- 原创与许可证声明：本阶段新增契约、生成器、登记表与测试均为本仓原创编写；参考的两个公开仓（`omnimux-client` 与 `omnimux-gateway`）均为 `AGPL-3.0`，无第三方非兼容代码复制。

## 旧标准变更

- `plugins/plugins/omnimux-market/src/client/preset-skill-lookup.test.js` :: `15 款技能都在货架上，且分类、文案、封面齐备`
  - 原断言：写死 `inCategory.length === category.skills.length`（`创作视频` 恰好 8 款、`创作图片` 恰好 6 款）。
  - 变更理由：Phase 0 在 `preset-shelf.json` 正式补齐 5 款已随包高价值技能（`创作视频` 增至 12 款、`创作图片` 增至 7 款），原历史恢复 14 款清单仍须全量存在。
  - 新期望证据：该用例校验 `inCategory.length >= category.skills.length` 保留全部 14 款历史项逐字段核验，并新增独立用例验证新补齐 5 款均为 `bundled: true, available: true, installed: false`；`skill-picker-logic.test.js` 精确锁死总数 `38` 与各分类计数，`generate-preset-skills.test.mjs` 精确锁死总数 `38` 与 `omni-agent` / `tiktok-agent` 列表一致性。
- `plugins/plugins/omnimux-market/src/client/skill-picker-logic.test.js` :: `filterPresetSkills filters by category, search query, and legacy aliases`
  - 原断言：写死 `{ 创作视频: 8, 创作图片: 6, 分析洞察: 11, 文案运营: 8 }`。
  - 变更理由：Phase 0 向默认预设正式补齐 `app-social-video`、`ugc-ad-replicate`、`short-drama-selling`、`clip-craft`（`创作视频` +4）与 `viral-slideshow-replicate`（`创作图片` +1）。
  - 新期望证据：精确断言 `{ 创作视频: 12, 创作图片: 7, 分析洞察: 11, 文案运营: 8 }` 且各分类筛选数量严格守恒。
- `plugins/plugins/omnimux-market/src/client/skill-picker-logic.test.js` :: `tiktok-agent preset carries complete per-skill metadata across 4 categories (33 skills)`
  - 原断言：用例名与断言固定为 `33` 项技能。
  - 变更理由：同上，默认预设货架由 `33` 扩展为 `38` 项随包技能。
  - 新期望证据：用例重命名为 `38 skills` 并断言总数 `38` 及新增 5 项标题全量存在、元数据完整且不伪造 `installed: true`。
- `plugins/plugins/omnimux-market/src/expert/catalog-provider.test.js` :: `catalog provider exposes bundled community playbook ugc-unboxing-hook (#405)`
  - 原断言：验证 `bundled-skills.json` 中的 `ugc-unboxing-hook` 可通过 `provider.get` 解析。
  - 变更理由：`ugc-unboxing-hook` 与 `ugc-ad-replicate` / `create-selling-video` 能力完全重叠且无任何业务入口引用，已按治理清单在 Phase 0 正式下线。
  - 新期望证据：替换为验证仍在列的 `bggg-data-amazon` 与 `hypit-setup` 保持 `modelInvocable: false, userInvocable: true` 且解析有效 `SKILL.md`，并新增反向断言确认 `ugc-unboxing-hook` 不再暴露。
- `plugins/plugins/omnimux-market/tests/e2e/skill-picker-compact-taxonomy.e2e.spec.js` :: `E2E 真实浏览器几何：360px/380px 技能面板 4 分类 Tab 零溢出且经真实 i18n 解析的 33 项技能零省略截断`
  - 原断言：用例名与断言固定为 `33` 项技能。
  - 变更理由：同上，默认预设货架由 `33` 扩展为 `38` 项随包技能，且真实浏览器探测发现既有 `skill.desc.clip-craft` 长达 550px 会溢出 346px 行宽。
  - 新期望证据：用例更新为 `38` 项并同步收敛 `skill.desc.clip-craft` 短文案，实测 `360px` / `380px` 下 4 分类 Tab 零溢出且 38 项标题与描述全部零省略截断。
- `plugins/plugins/omnimux-market/src/client/skill-linkage.test.js` :: `filterPresetSkills 按恢复后的分类归档：创作视频 7 款、创作图片 8 款`
  - 原断言：写死 `videoSkills.length === 8` 与 `imageSkills.length === 6`。
  - 变更理由：Phase 0 向默认预设货架补齐 `app-social-video`、`ugc-ad-replicate`、`short-drama-selling`、`clip-craft`（`创作视频` +4）与 `viral-slideshow-replicate`（`创作图片` +1）。
  - 新期望证据：用例标题与断言同步更新为 `创作视频 12 款、创作图片 7 款`，保持 4 个快捷方式归属及取消分类返回空集断言不变。
