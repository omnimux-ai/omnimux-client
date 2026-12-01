# Spec: 视频复刻配方 R1.5 体验与信号修补 (#507)

## 问题与目标

在 R0 与 R1 闭环落地并上线隔离 Dev 验证后，发现三项阻碍真实复刻体验与信号可信度的问题：

1. **禁用菜单项提示热区过窄（`omnimux-inspiration`）**：右键菜单与卡片更多菜单中的禁用项（如未拆解时的「存为配方」）将 `<Tooltip>` 套在行内 `<span>` 上，实际悬停区域仅覆盖文字宽度，鼠标落在同行的图标或右侧空白区域时不会出现「先完成拆解」说明。
2. **节拍检测在真实混音音轨回退默认值（`omnimux-clip`）**：`BeatDetectionEngine.detectOnsets` 对 5 帧平滑、75% 重叠的 RMS 包络同时施加 `current - prev > localThreshold * 0.3` 的单帧陡坡门槛；真实商业视频与带背景乐口播音频达不到该瞬时坡度，导致检出 0 到 1 个起音点并回退到 `120 BPM` 与 `confidence: 0`，甚至对纯静音也伪造 120 BPM 拍点。
3. **`video_analyze` 返回非无损 JSON（`omnimux-video`）**：`executeVideoAnalyze`（及兄弟路径 `executeVideoReversePrompt`、`video_scene_detect`）在缺省字段处保留了显式 `undefined` 值（如 `dest: undefined`、`jobId: undefined`、`appendix: undefined`、`end: undefined`），触发宿主工具管道的 `value is not lossless JSON` 校验失败。

目标是在不改动公共契约的前提下完成三项根因修复，并通过真实隔离 Dev 全流程验收：验证三项修复，并使用已保存配方完成 1 次真实 R1 完整套拍导出，形成相对 R0 基线的客观对比数据。

## 根因与方案

1. **禁用菜单项提示热区（演示先行）**：
   - 将 `hydrateCardMenuEntries` 中含 `hint` 的标签包装为块级占满标签列宽的 `<span className="omx-menu-hint-target">`，并在 `.omx-card-context-menu` 下为其所在行建立定位上下文，通过 `::after` 覆盖整行按钮区域同时保持单行省略号截断不破坏。
   - 右键菜单 `InspirationContextMenu` 与卡片 `⋯` 菜单 `InspirationCardMenu` 共用 `hydrateCardMenuEntries` 与 `.omx-card-context-menu`，两处同步生效。
2. **节拍检测算法重构（`BeatDetectionEngine`）**：
   - 支持多声道混音下混为单声道，避免右声道主导立体声丢失信号；对纯静音或近静音（全局 RMS 低于阈值）直接返回 `confidence: 0` 与空拍点数组，不再伪造 120 BPM 拍点。
   - 采用加 Hann 窗短时傅里叶变换计算对数压缩半波整流谱通量（含 250 Hz 以下低频通量用于强拍判定），减去局部滑动均值得到自适应起音强度包络。
   - 在 `[minBpm, maxBpm]` 滞后区间内用归一化自相关结合倍频与半频谐波评分估计主速度，并通过抛物线插值精细化滞后、以中位噪声基线校准置信度，最后搜索最优相位对齐格线与局部起音吸附生成拍点与强拍序列。
3. **无损 JSON 输出边界（`omnimux-video`）**：
   - 新增共享辅助 `sanitizeLosslessJson`，按无损 JSON 规则移除 `undefined`/非 JSON 自有属性、消除 `-0` 并规范非有限数值与稀疏数组，在结构本就合法时保持原对象引用不变。
   - 同时从源头修正 `analyze.js`、`reverse.js` 与 `scene.js` 的可选字段构造，并在 `omnimux-video/src/index.js` 全部 4 个工具的 `execute` 出口统一收口过滤。

## 假设

1. 当禁用菜单行通过 `.omx-menu-hint-target` 与行级定位伪元素覆盖整行时，在真实浏览器亮暗双主题及窄屏下，悬停禁用行的左侧图标、文字区或右侧留白均可触发「先完成拆解」提示，且相邻可用菜单项点击与单行省略截断不受影响。
2. 当 `BeatDetectionEngine` 使用全声道下混、对数谱通量、谐波自相关与噪声基线置信度时，真实视频背景音轨与带底噪的合成多节奏样本均可测得准确 BPM 与有效置信度，而纯静音诚实返回零置信度与空拍点。
3. 当 `omnimux-video` 源头省略空可选字段且工具出口经过 `sanitizeLosslessJson` 归一化时，`video_analyze`、`video_reverse_prompt` 与 `video_scene_detect` 在缺失可选字段或嵌套异常数值下均严格满足宿主 `snapshotJsonValue` 无损 JSON 约束。

## 证伪方式

1. 通过 `git stash` 或临时还原生产修复文件、仅保留新增与强化后的回归测试，分别运行 `omnimux-inspiration` 菜单测试、`omnimux-clip` 节拍分析测试与 `omnimux-video` 无损 JSON 测试：验证缺失修复时新增用例必然失败。
2. 恢复全部修复并执行 `build:all`、三包单测与全仓静态门禁，确认全部转绿。

## 验收标准

1. **演示先行与菜单热区（`omnimux-inspiration`）**：交付独立 HTML 演示并在真实浏览器完成亮暗主题与窄屏审查；单元测试覆盖 `omx-menu-hint-target` 与整行热区 CSS 规则；Dev 实测禁用「存为配方」左中右三区悬停均稳定弹出「先完成拆解」。
2. **节拍检测精度与边界（`omnimux-clip`）**：带连续底噪的非 120 BPM（如 104 / 140 BPM）测试音频与右声道立体声测试音频可测出真实 BPM 且 `confidence > 0.4`；纯静音返回 `confidence === 0` 且 `beatCount === 0`；Dev 实测真实参考视频返回非回退节拍与正置信度。
3. **无损 JSON 输出与兄弟路径（`omnimux-video`）**：`video_analyze`、`video_reverse_prompt`、`video_scene_detect` 与全部已注册工具输出通过严格无损 JSON 校验函数（拒绝 `undefined` 属性、`-0`、`NaN`、`Infinity` 与非普通原型），且不破坏现有严格引用断言；Dev 实测 `video_analyze` 在不传 `dest` 时成功返回结构化五维拆解。
4. **R1 完整套拍导出基线对比**：基于已保存 `omnimux.replication-recipe/v0.1` 配方在隔离 Dev 完成 1 次真实商品视频套拍与 MP4 导出，经 `ffprobe` 与抽帧拼图目视核验合格，并记录相对 R0 基线的墙钟耗时、报错次数与纠偏轮次对比。
