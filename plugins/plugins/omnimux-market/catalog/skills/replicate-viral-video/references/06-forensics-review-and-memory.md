# 确定性取证、看图复核融合与用户纠偏记忆

本指南汇总 Phase 3A 至 3C 落地的确定性取证工具、反幻觉融合规则、断点续跑状态机与仅用户确认可写的记忆脚本用法，配合 [01-deconstruct-and-brief.md](01-deconstruct-and-brief.md) 与 [02-route-and-asset-plan.md](02-route-and-asset-plan.md) 执行。

## 1. 确定性取证工具链（零 Python 基线）

| 工具 / 子能力 | 输出重点 | 典型时机 |
| --- | --- | --- |
| `video_process` (`video_forensics`) | 容器取证（`transcoded`、`aigc_declared`、拍摄设备）、24→30 重复帧检测、11 类转场、常驻叠加框、复用镜 `sameClipAs`、`still-motion` 运动估计、光线色板线索与 11 类制作方式启发式预测 | 拆解阶段最先运行，为 `video_analyze` 提供客观事实底座 |
| `video_process` (`video_survey`) | `overview` / `zoom` 自适应接触表（含帧数降级标记）与 `pack_ir` 分层 `VIDEO.md` 中间表示（须传顶层 `dest` 输出目录） | 长片或镜头密集片快速定位关键段与疑点帧 |
| `video_process` (`audio_analyze`) | 纯 JS FFT/STFT/HPSS：人声/歌唱风格、BPM/拍点/卡点率/调性/段落变化、24 频段底噪跳变 `perClipAudio`、非拍点音效候选与概率化 `soundSources` | 拆解音频节奏与音轨来源时运行；无音轨自动返回 `no_audio_stream: true` |
| `video_process` (`audio_stems`) | 可选 `uv` 托管 ONNX（`UVR-MDX-NET-Inst_HQ_3.onnx`）分离 `vocals.wav` / `music.wav` / `other` | `audio_analyze` 提示混音人声可靠性低或需单独核验伴奏时按需调用 |
| `video_process` (`video_clean_region`) | `auto`（复用叠加框检测）或手动框选清除烧录字幕/角标/水印；按边界余量自动选 `delogo` 或 `boxblur` | 制备干净首帧与动作驱动参考片前运行 |
| `video_process` (`video_drive_prep`) | `prepare`（掩码去字幕后按 12fps 运动低谷/拍点切段）；`join`（严格物化每一段并对齐时长拼接，**缺段即报错，绝不混入原片**） | `motion-drive` 大幅全身动作复刻阶段运行 |
| `video_process` (`video_compare`) | `scoreDiff` 逐帧与逐段 SSIM+MAE 量化评分、最差帧提取与 `reveal_slowmo` 慢放揭秘 | 阶段五复刻片与原片定量比对 |

## 2. 看图复核融合与防幻觉规则（`video_analyze`）

向 `video_analyze` 传入可选 `forensics` 与 `audio_analysis` JSON 时，运行时会先注入确定性上下文，再按纯函数 `fuseForensicsWithAnalysis` 融合输出：

1. **硬证据优先**：容器含 `aigc_declared` 或检出规律 24→30 重复帧时，不得仅凭“画面看起来很真”改判为 `live-action`；若模型仍给出 `live-action`，自动封顶置信度 `<= 0.7`、标 `unconfirmed: true` 并记录 `counter_evidence`。
2. **平台转码禁用噪声推断**：微信/抖音/TikTok 等转码视频（`transcoded: true` 且无 AIGC/重复帧硬证据）二次压缩抹除了传感器噪声，`live-action` 与 `ai-video` 判定自动封顶 `<= 0.7` 并标 `unconfirmed: true`。
3. **单镜头判 AI 先写反方证据**：单镜头且无 AIGC 声明与 24→30 重复帧时，若描述与反方证据中未检出明确 AI 破绽（形变、闪烁、物理错误、文字乱码、畸变），置信度封顶 `<= 0.7` 并列出实拍或定格动画反方可能。
4. **无看图模型降级（`no_visual_model`）**：严禁推翻确定性取证标签，必须在 `uncertainties` 开头声明未接入看图模型并保留待确认标记。
5. **复核字段落盘**：在 `video-replication-plan.json` 逐镜填写 `imageReviewDecision`（`confirm` | `override` | `unconfirmed`）；选 `override` 必须填写 `imageReviewReason` 证据原因，复用镜填 `sameClipAs`（禁自指、禁前向引用、禁链式、禁入 `generationUnits`）。

## 3. 断点续跑与混合自备素材（`replication_state.mjs`）

长任务中断恢复或混合用户自备真实素材时，使用零依赖异步状态脚本（维护 `state.json`、`user-clips.json` 与 `status.md`，原子写入）：

```bash
# 幂等初始化（重跑保留已完成镜头，加 --reset 才重建）
node <skill_dir>/scripts/replication_state.mjs init --plan <work_dir>/video-replication-plan.json --state-dir <work_dir>

# 登记已生成并通过校验的非空镜头文件（拒绝与原片相同路径）
node <skill_dir>/scripts/replication_state.mjs record-generated --state-dir <work_dir> --shot s1 --file <abs_mp4>

# 登记用户自备实拍/录屏/授权影视片段（解锁 blocked_need_user_media）
node <skill_dir>/scripts/replication_state.mjs record-user-clip --state-dir <work_dir> --shot s2 --file <abs_mp4> --note "用户录屏"

# 查看待生成/待补素材/可复用与已就绪清单
node <skill_dir>/scripts/replication_state.mjs next --state-dir <work_dir>
node <skill_dir>/scripts/replication_state.mjs status --state-dir <work_dir>
```

> 缺失、空文件或 `blocked_need_user_media` 镜头均会显式阻塞；严禁拿原片片段作为占位混入最终成片。

## 4. 仅用户确认可写的纠偏记忆（`replication_memory.mjs`）

默认存储目录取 `$OMNIMUX_REPLICATION_MEMORY_DIR` 或 `$DSH_HOME/video-replication/memory`（也可显式传 `--memory-dir`）。**严禁把 Agent 猜测写入记忆**：`correct` 与 `prefs` 必须带 `--confirmed-by-user`，否则直接报错拒绝（`user-confirmation-required`）。

```bash
# 检索当前原片哈希历史纠偏、重复 >= 2 次的高频误判模式与长期偏好
node <skill_dir>/scripts/replication_memory.mjs lookup --source-hash <sha256> --from ai-video

# 仅在用户明确纠偏后记录（支持 11 类制作方式）
node <skill_dir>/scripts/replication_memory.mjs correct --confirmed-by-user --source-hash <sha256> --from ai-video --label stop-motion --shots 3,5 --note "用户指出是定格动画"

# 仅在用户明确表达长期偏好后记录
node <skill_dir>/scripts/replication_memory.mjs prefs --confirmed-by-user --key targetModel --value kling-4.0 --note "汇报尽量精简"

# 导出用户纠偏样本为 JSON 或 YAML 离线评测集（不自动改分类权重）
node <skill_dir>/scripts/replication_memory.mjs export-eval --format yaml --dest <work_dir>/user_labels.yaml
```
