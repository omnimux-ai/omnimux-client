# 关键帧卫生与模型方言提示词 Lint 规范

本指南整理生成前的关键帧准备铁律与主流视频模型的提示词方言规则，配合 `scripts/validate_video_replication_plan.mjs` 的 `lintPromptForModel` 自动检查执行。模型时长上限、参考图/参考视频数量上限一律以运行时 `omnimux_models_list` 返回的真实契约为准，不得凭经验硬编码静态参数表。

## 1. 关键帧与参考视频通用铁律

1. **先擦字幕再送参考**：送入 I2V、首尾帧或全能参考的源帧与参考视频片段，必须先经 `video_clean_region`（`auto`/`delogo`/`boxblur`）或 `video_drive_prep` 清除原片烧录字幕、花字、贴纸与水印（对应计划中 `sourceFrameClean: true` / `sourceClipClean: true`），否则模型会把旧文字学进新画面并输出乱码。文字与角标统一留到 Clip 时间轴用原生字幕与图形模板叠加。
2. **换主体必先重绘首帧**：声明 `swaps` 替换商品、服装或人物后，禁止把仍显示原主体的原片首帧直接送入 I2V 或首尾帧模式（会被校验脚本以 `stale-unredrawn-source-frame` 阻断）。先调用 `omnimux_image_submit` 合成换好新主体的清晰首帧，记入 `redrawnFirstFrame` / `redrawnFramesReady: true`；跨镜复现同一角色时，将首镜定妆帧作为后续镜头基准参考图锁住五官与服装。
3. **首帧模式只写运动与运镜**：首帧已锁定的画面静态元素（人物外貌、服装颜色、背景陈设）不要大段重复描写，否则模型会削弱动作幅度；正文集中描述可见动作顺序、微表情变化、物理终点与镜头运动。
4. **画幅与清晰度匹配**：首尾帧尺寸比例必须与目标输出一致，分辨率不低于输出规格；避免选用淡入淡出、转场残影或手脸运动模糊的帧作首帧。首尾帧两帧构图差异过大时拆成两段生成，避免模型强行插出畸变变形。
5. **接力生成防劣化**：用上一段尾帧接下一段首帧时，尽量减少连续接力次数，能回到原始清晰基准帧就回；在 Clip 装配接缝处建议裁去前一段末尾约 6 帧与后一段第 1 帧，减轻接缝发糊与跳帧。
6. **真人脸限制核查**：部分视频模型不接受带真人脸的参考帧或参考视频；提交前先核对 `omnimux_models_list` 与平台说明，涉及真人出镜参考时优先使用获授权角色图或重绘后的虚拟定妆帧。

## 2. 预检脚本自动校验的模型方言规则

在计划顶层设置 `targetModel` 或在 `generationUnits[].model` 指定型号后，`validate_video_replication_plan.mjs` 会执行以下确定性检查：

| 检查范围 | 错误/告警码 | 触发规则与修复建议 |
| --- | --- | --- |
| 参考图与视频编号越界 | `prompt-ref-index-out-of-bounds`（error） | 提示词引用 `@图片N` / `@ImageN` / `@ElementN` / `@SubjectN` / `<IMAGE_K>`（注：`<IMAGE_K>` 按 0 基计数，`<IMAGE_0>` 对应第 1 张图）或 `@视频N` / `@VideoN` 超出声明的 `refImageCount` / `refVideoCount`，或 1 基标签出现 `0`；统一按实际上传顺序重新编号 |
| 多镜编号数量对齐 | `prompt-shot-count-mismatch`（error） | 多镜生成单元（`shotIds.length > 1`）中出现了镜头编号且最大编号不等于 `shotIds.length`，或单镜出现编号 `> 1`；按当前单元实际镜头数重写 |
| Seedance 2.5 长度与触发词 | `prompt-model-length-exceeded` / `prompt-seedance-edit-trigger-word`（warn） | 兼容网关 ID `seedance-2-5*` 与 `seedance-2.5*`；中文超过 500 字建议精简静态描述；在参考生片模式（含 `frames`/`keyframes`/`remix`，非 `edit`）下出现「编辑视频 / 增加 / 加上 / 删除 / 去掉 / 修改 / 替换 / 改成 / 换成 / 延长 / 延续 / 续写」容易误触发编辑或续写任务，改用正面描述目标画面 |
| Seedance 2.0 禁写单镜秒数 | `prompt-seedance20-forbid-seconds`（error） | 兼容网关 ID `seedance-2-0*` 与 `seedance-2.0*`；出现「镜头1（3s）」或「从 2 秒起」等精确秒数指令会导致不稳定；改为仅用顺序镜头标记（镜头1、镜头2） |
| Kling 系列抽象质量词与多图分工 | `prompt-abstract-quality-buzzword` / `prompt-kling-missing-asset-roles`（warn） | 出现 `premium look`、`masterpiece`、`8k`、`best quality` 等空词时替换为具体光线与物理运镜；`refImageCount >= 3` 时需添加 `[Asset Roles]` / `参考图分工` / `素材职责` 分段明确各图职责 |
| MiniMax / Hailuo 长度上限 | `prompt-model-length-exceeded`（warn） | 总字符超过 2000 时精简静态重复描写 |
| Vidu / PixVerse / Wan 长度与空词 | `prompt-model-length-exceeded` / `prompt-abstract-quality-buzzword`（warn） | 总字符超过 1200 时聚焦主体动作与构图；`wan*` 同样禁抽象质量空词 |
| Veo / Runway / Sora 英文正文偏好与空词 | `prompt-model-prefers-english` / `prompt-abstract-quality-buzzword`（warn） | 去除引号台词后剩余正文中文占比过高时改用简洁英文，保留台词原文在引号内；`sora*` 同样禁抽象质量空词 |

## 3. 生成单元与离散蒙太奇防护

- 同一场景、同一角色的连续镜头优先合并为一个 `generationUnits` 条目（单单元连续硬切建议控制在 8 至 10 秒以内，且不超过 `omnimux_models_list` 返回的 `totalMaxDurationSec`），减少跨镜漂移与调用次数。
- 若 3 个及以上镜头彼此没有共享角色、且场景频繁跳切（离散蒙太奇），不要塞进无时间戳的多图参考池（`keyframes`）；改用逐镜 `frames` 锁首尾帧或 `edit` 策略避免跨镜头串角色。
- 单个生成单元时长小于 1.5 秒时易产生不稳定抽搐（`short-unit-unstable`），建议与同场景相邻镜头合并，或按模型最小时长生成后在 Clip 按 1.0x 原速自然裁切。
