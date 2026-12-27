# 宣传片开工前「AI 生成 vs 代码动效」双通道决策门说明

## 背景与目标

为避免创作者在宣传片、产品片、发布视频与功能演示开工时误选生产通道（拿视频生成模型硬画精准软件界面与数字，或拿代码动效硬造真人实景，或误用重型动效渲染器做透明字幕叠加），在现有四套内置技能中补齐统一的原创前置决策门，不新增重复技能、不改目录计数、不改跨仓共享锁定文件：

1. `create-selling-video`：新增 `references/channel-decision-gate.md` 作为双通道主决策门（三路边界、五条顺序判据且判据 3 一票否决、节点 A/B/C 与三不打扰纪律、A/B/C/D 四大场景与广义宣传片拆解、混合接力视觉同源顺序、8 条交互纪律与自检清单），并在 `SKILL.md` 阶段 3 接线；保持 `references/kernel-methodology.md` 锁定未改。
2. `app-social-video`：在未锁定的 `references/desktop-runtime-binding.md` 补充双通道决策门与三档 `productionTier`（`faceless` / `light-pov` / `talking`）的映射及视觉同源顺序，在 `SKILL.md` 阶段 3 加一句指引；保持 `references/01` 至 `04`、`schemas/*`、`scripts/*` 锁定未改且 `references/` 维持 6 个文件。
3. `clip-motion-code`：将适用边界升级为「AI 生成 vs `clip_motion_clip` vs `clip_templates`」三路决策门，补齐判据 3 环境与真实素材一票否决及混合接力视觉同源与 `clip_analyze`（`mode: "beats"`）对齐规则；保持 `disable-model-invocation: true` 与 `clip_*` 工具域边界。
4. `skill-finder`：在第 1 步补齐宣传片与产品视频前置双通道分流指引，并将 `clip-motion-code` 列入效率工具地图；保持工具引用限于 `skillhub_*`。

## 方法论来源与原创声明

- 方法论参考：`tomatoparkdao/omniailab-ai-director` @ `5b75e76a9cf5ddb450be41153b1ebb09d90108b0`（MIT 许可）。
- 仅提炼通道判断与混合接力的方法结构，正文全部为 OmniMux 第一方原创中文重写，绑定 OmniMux 真实工具面（`workflow_*`、`clip_motion_clip`、`clip_templates`、`clip_edit`、`clip_analyze`、`clip_diagnostics`、`clip_snapshot`），不含第三方品牌、硬编码模型名、未授权外链或中点字符（`U+00B7`）。

## 假设

1. `create-selling-video/references/kernel-methodology.md` 与 `app-social-video` 的 `references/01` 至 `04`、Schema 及校验脚本在 `catalog/kernel-checksums.json` 中保持逐字节不变。
2. `clip-motion-code/SKILL.md` 继续保持 `disable-model-invocation: true` 以符合全局上下文预算，且只引用 `clip_*` 域工具。
3. `skill-finder/SKILL.md` 只引用 `skillhub_list`、`skillhub_search`、`skillhub_install`，不跨入 `workflow_*` 或 `clip_*` 工具域。
4. `app-social-video/SKILL.md` 行数维持在 100 行以内，所有改动技能入口均维持在 140 行与 11,000 字节以内。

## 证伪方式

1. 若 `verify:skill-kernel` 报告 `create-selling-video` 或 `app-social-video` 任一锁定文件哈希漂移，说明误改了跨仓共享内核，须立即回退。
2. 若 `verify:skills` 或 `promo-dual-channel-gate.spec.js` 检出任一入口超预算、中点字符、第三方品牌/模型/路径残词、断链、越域工具引用或 `clip-motion-code` 丢失 `disable-model-invocation: true`，则判定未达标。
3. 若 `app-social-video-skill.spec.js`、`short-drama-selling-skill.spec.js`、`omnimux-market` 或 `omnimux-clip` 测试出现回归失败，则判定破坏既有契约。
