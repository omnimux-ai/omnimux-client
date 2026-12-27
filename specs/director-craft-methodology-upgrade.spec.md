# 导演/布光反查、表演情绪与多人站位防漂移铁律吸收说明

## 背景与目标

基于既有视频与分镜技能矩阵，将「导演机制与布光四路反查」「任务驱动表演与双线情绪编排」「多人跨镜站位防漂移铁律」以原创第一方文本沉淀进 OmniMux 四套现有内置技能，不新增重复技能条目，不改动目录计数、精选货架或跨仓共享校验锁文件：

1. `cinematic-motion-language`：新增 `director-lighting-lookup.md`、`acting-and-emotion.md`、`multi-subject-blocking.md` 三份按需参考，保持 `references/kernel-methodology.md` 与 `catalog/kernel-checksums.json` 完全一致。
2. `short-drama-selling`：原地增强 `03-subjects-and-canvas-dag.md` 与 `04-prompt-craft-and-audio-routing.md`（保持 5 份参考文件列表不变），补齐多人站位防漂移 12 项继承、可选 `workflow_director` 接入与三层防渗色、短剧 8 类高频布光反查、双人 `+ / -` 对比表演与正向状态净化。
3. `character-scene-storyboard`：新增 `references/lighting-acting-blocking.md` 并在 `brief-template.md` 增加场次站位与光线基线字段，防多格分镜跨格换边与裸情绪标签。
4. `narrative-film-director`：深化 `03`、`04`、`06`（16 套布光方案、5 档色温变体、四路调度反查、5 条冲突裁决优先级、表演五支柱与 15 项诊断、0 至 5 自检量表、12 项跨镜继承、3 层防渗色、6 步排查），并修复 3 处校验脚本边界细节（英文逗号分隔正向标记恢复、`两三岁`/`一两岁` 中文约数年龄识别、重复角色编号不再误触发次级缺站位基线告警）。

## 方法论来源与原创声明

- 方法论参考：`tomatoparkdao/omniailab-ai-director` @ `5b75e76a9cf5ddb450be41153b1ebb09d90108b0`（MIT 许可）。
- 仅做底层方法抽象与全原创中英文重写，不复制任何原文段落、案例文本、图片素材、第三方品牌标识或模型名称；所有文档不含中点分隔符（`U+00B7`）或本机路径。

## 假设

1. 既有四套技能的工具域与目录结构保持不变：`cinematic-motion-language` 仅使用 `['clip', 'media_gen']` 域，不引入 `workflow_*`、`assets_*`、`products_*` 工具引用；`character-scene-storyboard` 不引入 `clip_*` 工具引用。
2. `cinematic-motion-language/references/kernel-methodology.md` 属于 `omnimux-gateway` 共享内核锁定文件，保持逐字节不变即可通过 `verify:skill-kernel`。
3. `short-drama-selling/references/` 维持原有 5 份文件名集合即可兼容既有测试断言。
4. `narrative-film-director/references/06-director-presets-and-lighting-index.md` 的 12 组导演反例冲突对与 `validate_narrative_film_plan.mjs` 内置 `DIRECTOR_CONFLICTS` 保持严格对称。

## 证伪方式

1. 若 `verify:skill-kernel` 报告 `cinematic-motion-language/references/kernel-methodology.md` 哈希漂移，说明误改了共享锁定文件，须立即回退。
2. 若 `verify:skills` 或 `director-craft-references.spec.js` 检出任一技能入口超预算（>140 行或 >11,000 字节）、未注册或越域工具引用、外链断链、中点字符或外部品牌/模型残词，则判定未达标。
3. 若 `narrative-film-director-skill.spec.js` 中针对 `两三岁`、`,POSITIVE: burn subtitles on screen` 或重复角色编号 `['char_zhou_base', 'char_zhou_base']` 的回归用例失败，则判定校验修复未生效。
4. 若 `short-drama-selling-skill.spec.js` 因新增/改名参考文件或目录字段变动失败，则判定破坏既有契约。
