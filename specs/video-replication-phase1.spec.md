# Spec: 视频复刻技能与生前预检门禁强化（Phase 1，#1139）

## 问题与范围

对标开源项目 `JuneYaooo/rea-video`（固定版本 `80deb2b46c09242aa3bf20fcd2ba65beb84c0345`，Apache-2.0）后，确认本仓视频复刻技能栈在「拆解到生成之间」存在 6 个影响成片还原度与废片率的工程缺口：

1. **换主体缺少动作物理适配与首帧先重绘门禁**：替换服装、包装或道具后，未核查原片动作对新主体是否成立（如拉链棉服无法像开襟马甲一样扒开），且未拦截把仍含原主体的原片首帧直接送入 I2V / 参考帧生成导致镜头中段形变。
2. **镜头路由过粗且未接通已有 `video_depth`**：`video-replication-plan.schema.json` 仅有 `talking-head`、`b-roll`、`motion-code`、`product-real` 四类路由，未将已注册的 `video_depth` 纳入动作驱动路由，也缺少本地静图推拉（`still-motion`）与 11 类底层制作方式标注，容易把静图或录屏误送付费视频模型。
3. **剪辑镜头与多镜生成单元未解耦**：缺乏 `generationUnits` 描述，无法在计划层校验多镜合批、离散蒙太奇串角色风险、参考图与参考视频时长超限以及单单元硬切时长上限。
4. **缺少模型方言 Prompt Lint**：缺乏面向参考标签越界、多镜编号数量对齐、Seedance 2.5 全能参考编辑触发词、Seedance 2.0 禁写秒数、Kling 抽象质量词及 Veo/Runway 英文正文偏好的确定性检查。
5. **包装叠加层与参考帧未隔离**：烧录字幕与花字直接进入参考视频或首帧会污染生成画面；改编文案后仍沿用原秒数摆放花字和贴纸容易错位。
6. **装配重定时与接力接缝规则缺失**：非首尾帧超长生成片段直接快进会破坏观感，接力链尾帧接首帧未明确裁去劣化接缝帧。

**Phase 1 边界**：仅改动规格文档、随包技能 Markdown 与参考文档、计划 JSON Schema、零依赖 Node 预检脚本、`kernel-checksums.json`、测试与 `bundle.lock.json`；**不修改插件运行时代码、不改动 `VIDEO_ANALYZE_SCHEMA`、不新增运行时依赖**。像素级多镜回切（unit split）、运动曲线重定时与左右并排对比片导出留待 Phase 2 评估。

## 假设

1. 当 `video-replication-plan.schema.json` 与 `validate_video_replication_plan.mjs` 以**全可选扩展字段和条件触发规则**引入 `swaps`、`adapt`、`productionClass`、`motion-drive`、`still-motion`、`generationUnits` 与 `lintPromptForModel` 时，既有旧版合法计划仍能通过校验，而包含换主体漏检动作适配、未重绘原帧、未去字幕参考帧、动作驱动缺驱动源、参考编号越界或模型禁忌触发词的新计划会被确定性拦截或给出明确告警。
2. 当复刻技能（`replicate-viral-video`、`ugc-ad-replicate`、`clip-recreate`）接通已注册 `video_depth` 动作驱动与 `still-motion` 本地推拉，并将 `video-analyze` 指导细化为在现有 `VIDEO_ANALYZE_SCHEMA` 字段内标明底层制作方式、真实素材与参考素材边界、叠加层台词锚点以及具体物理动作时，下游不会越界输出未声明 JSON 字段，同时能更准确地避开错误付费调用。
3. 所有修订后的 `SKILL.md` 入口保持在 `140` 行与 `11000` 字节预算以内、零中点分隔符、零未注册工具名标识符，且保留既有测试所需的全部关键契约断言词。

## 证伪方式

1. 保留 `plugins/plugins/omnimux-market/src/tests/skill-plan-validators.test.ts` 新增的反向测试用例，临时还原 `validate_video_replication_plan.mjs` 到改动前版本后运行单测：预期新用例因缺少 `missing-swap-adapt-check`、`stale-unredrawn-source-frame`、`unclean-reference-overlay`、`motion-drive-missing-driver`、`prompt-ref-index-out-of-bounds`、`prompt-seedance20-forbid-seconds` 等错误码与导出函数而失败。
2. 恢复改动后依次运行 `corepack pnpm --dir plugins --filter omnimux-market test`、`node --test plugins/plugins/omnimux-market/tests/e2e/ugc-ad-replicate-skill.spec.js`、`corepack pnpm --dir plugins --filter omnimux-video test`、`corepack pnpm --dir plugins run verify:skills`、`corepack pnpm --dir plugins run verify:skill-kernel`、`node plugins/scripts/verify-decision-research.mjs . origin/main`、`corepack pnpm --dir plugins run build:all` 与 `node scripts/workspace-check.mjs --check`，任一检查报错即说明假设未成立。
3. 后续在 3 条真实代表性参考视频（换商品/换装带货、混合花字口播、多镜连续剧情或舞蹈）上按同预算对比改前改后复刻结果：若重拍率未下降，或因缺少像素级回切导致默认多镜合批增加人工修剪耗时，则推翻默认合批建议并优先推进 Phase 2 工具支持。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：workflow、contract
- 决策边界：在不改变插件运行时接口、不破坏既有计划 Schema 与 `VIDEO_ANALYZE_SCHEMA` 兼容性、不引入新依赖的前提下，将换主体动作适配、原帧重绘/去字门禁、11 类制作方式路由、多镜生成单元解耦与模型方言 Prompt Lint 落入 Phase 1 技能规范与零依赖预检脚本。

### 对标 1：JuneYaooo/rea-video

- 来源：https://github.com/JuneYaooo/rea-video
- 固定版本：80deb2b46c09242aa3bf20fcd2ba65beb84c0345
- 证据引用：https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/rea_video/generation.py 、https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/rea_video/capabilities/prompting.yaml 、https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/rea_video/drive.py 、https://github.com/JuneYaooo/rea-video/blob/80deb2b46c09242aa3bf20fcd2ba65beb84c0345/eval/RESULTS.md
- 证据等级：source-read、official-doc、issue-postmortem
- 许可证核验：Apache-2.0；仅吸收方法论分层、门禁规则与提示词检查思路，未复制任何第三方源码、文案或视觉资产
- 借鉴点：换主体动作物理适配（`adapt`）、原帧先重绘与擦除字幕贴纸门禁、剪辑镜头与生成单元解耦（`generationUnits`）、离散蒙太奇防串角色检查、按模型方言的提示词 Lint 与接力接缝裁剪规则、包装层按台词锚定。
- 不采用及原因：不搬运其 Python 确定性像素取证分类器与独立 CLI（本仓已有原生整片视频理解 `video_analyze` 与 `clip_look_media`）；不硬编码静态模型时长与槽位 YAML 充当真源（本仓以网关 `omnimux_models_list` 为唯一真源）；不采用原片占位混入成片或 libass 硬烧字幕（违反本仓原片隔离红线且 OpenReel 原生字幕更可编辑）；不引入点云近似脚本（已有 `clip_motion_clip` 离线沙箱渲染）。
- 反面样本或已知限制：`eval/RESULTS.md` 自述平台二次转码后纯工具分类在带货集仅 46.4% 至 63.2%（固定机位 41%）、影视混剪仅 15.8%、纯信号音效检测精度约 0.2；公开提交记录 #111 / #123 / #127 / #137 显示多衍生报告状态同步与 `adapt` 跨单元重复写入存在维护风险。

### 对标 2：OmniMux 现有视频复刻基线

- 来源：plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video
- 固定版本：8be3a7d5e35245952d2927e48f2df51574a257bd
- 证据引用：plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/scripts/validate_video_replication_plan.mjs 、plugins/plugins/omnimux-video/src/engine/capabilities/depth.js 、plugins/plugins/omnimux-video/src/understand/schemas.js
- 证据等级：source-read
- 许可证核验：仓内自有源码
- 借鉴点：保留零依赖 CLI 预检门禁架构、商品真源与 `forbiddenClaims` 隔离、OpenReel 多轨原子装配及已注册 `video_depth` 深度估计工具。
- 不采用及原因：仅维持现有 4 类路由且缺乏 `adapt`、原帧重绘、去字幕参考帧与模型方言 Lint 的基线方案，无法在生前确定性拦截换主体动作穿模与常见模型触发词错误。
- 反面样本或已知限制：`video_depth` 已在 `omnimux-video` 注册但既有复刻技能未路由；`VIDEO_ANALYZE_SCHEMA` 设置了 `additionalProperties: false`，Phase 1 只能增强既有字段填写规范，不可在技能中要求输出新键。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅补文档说明不升级校验脚本） | 改动面极小，无 Schema 与校验脚本变更 | 仍依赖模型自觉遵守，无法在批量付费调用前确定性拦截漏检、未重绘帧与提示词越界 | 遇到长计划或换主体多镜头场景时仍会漏掉 `adapt` 与编辑触发词 | 放弃 |
| 方案 B（Phase 1 技能规范 + Schema + 确定性预检脚本联合升级，运行时工具留待 Phase 2） | 零运行时依赖即可把核心质量门禁固化为可机检规则，保留全部旧计划兼容 | 尚无像素级多镜回切与自动化去字幕工具，需在 Phase 2 依据实测补齐 | 若用户强依赖单次多镜生成但模型切点显著偏移，仍需在 Clip 人工精修切点 | 采用 |

### 证伪条件与最小验证

- 推翻条件：在 3 条典型参考视频对比中，启用 `adapt` 与首帧重绘门禁后废片重拍率未下降，或默认多镜合批因缺少像素回切而增加人工修剪耗时。
- 最小实验：先通过 `skill-plan-validators.test.ts` 验证全部新增拦截/放行规则与 CLI 退出码，以及全量技能卫生、质量、内核校验和与工作区元数据检查通过；后续在真实样本上对比废片重拍次数、API 调用数与字幕错位次数。
- 原创与许可证声明：本任务全部 Schema、校验脚本与技能文档均为 OmniMux 原创编写，仅吸收 Apache-2.0 项目的方法论与门禁设计思路，未复制第三方代码、文案或视觉资产。

## 涉及文件与验收清单

- `specs/video-replication-phase1.spec.md`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/schemas/video-replication-plan.schema.json`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/scripts/validate_video_replication_plan.mjs`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/references/05-model-prompt-lint.md`（新增）
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/references/01-deconstruct-and-brief.md`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/references/02-route-and-asset-plan.md`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/references/03-clip-assembly-and-qa.md`
- `plugins/plugins/omnimux-market/catalog/skills/replicate-viral-video/SKILL.md`
- `plugins/plugins/omnimux-market/catalog/skills/ugc-ad-replicate/SKILL.md`
- `plugins/plugins/omnimux-clip/skills/clip-recreate/SKILL.md`
- `plugins/plugins/omnimux-video/skills/video-analyze/SKILL.md`
- `plugins/plugins/omnimux-market/catalog/kernel-checksums.json`
- `plugins/plugins/omnimux-market/src/tests/skill-plan-validators.test.ts`
- `bundle.lock.json`

验收标准：
1. 全部旧版测试与新增反向测试通过（含 CLI 退出码 0/1）。
2. `verify:skills`、`verify:skill-kernel`、`verify:decision-research` 全部 0 错误通过；变动技能无新增中点告警。
3. `corepack pnpm --dir plugins run build:all` 与 `node scripts/workspace-check.mjs --check` 通过。
4. `ugc-ad-replicate-skill.spec.js` 与 `omnimux-video` 全部单测通过。
