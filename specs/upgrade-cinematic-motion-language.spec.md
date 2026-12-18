# Upgrade cinematic-motion-language Skill (P0)

## 假设

在 `cinematic-motion-language` 技能中新增两份按需加载参考文档（`references/ugc-and-realism.md` 与 `references/rhythm-and-audio.md`）并精简更新 `SKILL.md` 路由表与 `meta.yaml`，同时将 `SKILL.md` 控制在 Q2 渐进式披露预算（不超过 140 行与 11,000 字节）内，能够在不抬高常规电影运镜任务上下文税且不改动市场索引与运行代码的前提下，补齐手机前置自拍、第一人称 POV、物理真实感光学词表、节拍化一镜转场及静默/原生对白双轨音频契约。

## 证伪方式

在隔离工作树中依次执行 `verify-skill-quality.mjs --json`、`verify-skill-hygiene.mjs`、`verify-skill-bilingual.mjs`、`verify-decision-research.mjs`、`omnimux-market` 单元测试、`bundle-lock.mjs --check` 与 `workspace-check.mjs --check`。若出现任意 Q1 至 Q6 门禁报错、断链、超长告警、中点字符告警、外链/路径泄露或锁文件漂移，即证伪当前实现。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：workflow
- 决策边界：仅增量扩展 `plugins/plugins/omnimux-market/catalog/skills/cinematic-motion-language/` 的按需参考文档、`SKILL.md` 路由与 `meta.yaml` 元数据，不修改运行时代码、工具契约或市场索引文件。

### 对标 1：museaigen/awesome-muse-prompts

- 来源：museaigen/awesome-muse-prompts
- 固定版本：c1ee6239221ee31b55b41f5767358d834d0cf944
- 证据引用：https://github.com/museaigen/awesome-muse-prompts/blob/c1ee6239221ee31b55b41f5767358d834d0cf944/data/prompts.json
- 证据等级：source-read
- 许可证核验：MIT（仅蒸馏可泛化的机位约束、光学真实感词表、节拍动力学与音画契约方法论，零复制原始提示词文本或外链媒体）
- 借鉴点：前置自拍与第一人称 POV 机位耦合契约、用微观物理质感替代空洞形容词的去 AI 味词包、0 秒起手与 BPM/物理遮挡一镜转场语法、静默与原生对白双轨音频配额控制。
- 不采用及原因：不采用动辄数千字的逐帧堆砌写法，不硬编码特定第三方模型名称或参数，不引入原仓提示词全文与外链媒体地址，保留模型无关原则与 I2V 外观和表演分离机制。
- 反面样本或已知限制：原数据集图生视频样例普遍缺失输入参考底图，且部分超长样本存在同构模板重复，直接照搬会在上下文窗口有限或不支持原生音频的模型上截断或失效。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 维持现有 70 行五支柱词汇不变，无额外维护成本 | 缺少手机自拍/POV 机位、光学去 AI 味词包及音频对白契约 | 面对生活化短视频或含口型台词需求时只能输出抽象电影术语 | 放弃 |
| 方案 B（新增按需 references 模块） | 保持主入口精简与向后兼容，按场景按需加载新增词表与契约 | 需同步更新 `meta.yaml` 版本并重算 `bundle.lock.json` | 若未来需要绑定多工具流水线或独立货架入口则需另建技能 | 采用 |
| 方案 C（新建独立市场 Skill） | 可作为独立市场条目呈现并设计专门表单流 | 触发边界与 `cinematic-motion-language` 重叠，且需联动多处索引测试 | 仅补强提示词方法论时引入过多货架与维护开销 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若技能静态质量门禁（Q1 至 Q6）、卫生门禁、决策调研门禁或 `omnimux-market` 测试失败，或产生未授权范围外文件改动，则推翻当前方案。
- 最小实验：完成新增与修改后构建插件产物、重算 `bundle.lock.json`，并在工作树运行全套 Skill 静态校验脚本、`omnimux-market` 单元测试与 `workspace-check.mjs --check`。
- 原创与许可证声明：全部文档均基于技术方法论分析原创编写，未复制任何第三方源码、提示词原文或视觉素材，遵循本仓库 MIT 许可。
