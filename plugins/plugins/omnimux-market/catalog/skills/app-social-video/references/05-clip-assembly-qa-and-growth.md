# 阶段 5：Clip 多轨装配、客观质检、受控导出与投放迭代

素材与动效片段就绪后，统一在 `omnimux-clip` 组装为可编辑、可一键换钩子的工程，并完成三项客观核验后再交付或导出。

## 1. 查看与整理素材

1. 对未上轨的录屏或生成片段，先用 `clip_look_media` 生成带时间戳网格拼图确认可用时间段，再用 `clip_note_media` 写入 SHA-256 视觉笔记，避免后续重复看片。
2. 用 `clip_list`、`clip_create`、`clip_get` 获取或创建目标工程，记住实时 `revision` 与 `revisionEpoch`；需在界面查看时用 `clip_open`。
3. 动手套用图形或文字动效前，先调用 `clip_templates` 查阅真实可用模板 ID 与参数名，严禁臆造模板名。

## 2. 标准多轨装配（1 核多钩可切换）

通过 `clip_edit` 将装配意图收成清晰批次（大改前可先用 `validateOnly: true` 预演）：

- **V1 主画面轨**：0–3s 放当前版本的开场钩子片段，紧接 `coreDemoShots[]`（优先硬切与 2 至 6 帧 J/L-cut，不堆砌花哨转场）。
- **V2 真实 UI 与动效叠层轨**：放入真实 App 高清截图、录屏画中画或 `clip_motion_clip` 生成的 60fps 动效镜头，确保与口播和点击动作卡点同步。
- **A1 口播主轨**：铺入完整统一母带配音；可先调 `clip_analyze`（`mode: "transcript"`）检查死停顿与口癖区间并适度裁切，保留自然呼吸感。
- **A2 背景乐轨**：如使用 BGM，先调 `clip_analyze`（`mode: "beats"`）拿到真实节拍点后再做切镜对齐，并开启人声闪避与首尾短淡防爆音。
- **T1 词级字幕与克制花字轨**：优先使用 `omnimux_speech_to_text`（`response_format: "verbose_json"`）的词级时间戳导入原生动态字幕；竖屏 `9:16` 字幕置于中下安全区（距底边预留 12% 至 18% 避开平台原生按钮与进度条），高对比描边防背景吃字。
- **多钩变体生成**：保持中后段核心演示与主音轨不动，只替换 0–3s 的 V1/T1 钩子片段或通过 `clip_recipe_save` / `clip_recipe_export` 沉淀结构配方，方便快速派生 Hook 1 至 Hook 5 的测试版本。

## 3. 交付前必跑三项客观质检

严禁仅凭文本印象宣称「可以导出」，必须逐项拿到真实工具返回：

1. **工程结构体检**：调用 `clip_diagnostics`，清零所有黑场缝隙、同轨重叠、越界与缺失素材（`error` 须为 `0`）。
2. **多帧视觉实看**：用 `clip_view` 定位并使用 `clip_snapshot` 截取 3 至 6 个关键停留点（开场 0.5s 钩子、视觉爽点帧、UI 核心特写、字幕高亮、结尾 CTA），通过 `display_file` 展示并逐帧检查：
   - 真实 App 界面文字清晰无裁切、无 AI 变形；
   - 字幕、角标未遮挡主操作按钮或落入平台右侧互动栏/底部遮罩区；
   - 风格克制，无廉价叠层干扰视线。
3. **口播与音频核对**：调用 `omnimux_speech_to_text` 抽核成片口播，确认与台本一致、无漏词串音或爆音。

## 4. 受控导出与可选矩阵发布

1. **导出成片（必须先获用户确认）**：先交付可编辑 Clip 工程供人工微调；仅当用户明确批准导出时，才调用 `clip_export`（显式传 `confirm: true`，按目标平台指定 `aspectShape` 如 `9:16`，口播视频推荐 `loudnessTargetLufs: -14`）。分别核对 `fileSaved` 与画布回写状态。
2. **图文轮播交付**：`launch-carousel` 模式下逐页用 `display_file` 核查图片清晰度、文字不裁切、第 1 页无品牌/硬广泄露，确认无误后通过 `assets_create` 沉淀成品。
3. **可选发布与授权**：默认仅交付成片与配文草案；仅当用户明确要求创建发布草稿或发布任务时，才调用 `omnimux_activate_tools` 按需激活本地社媒域或云端账号发布域，通过 `social_accounts_list` / `omnimux_accounts_list` 核对授权状态，并在用户二次确认后调用 `social_publish_manage` 或 `omnimux_publish_create`。

## 5. 发布后数据复盘与钩子迭代

若用户已关联账号或回传数据，优先用 `omnimux_analytics_daily_metrics`、`omnimux_analytics_posts`（或按需激活 `social_ops` 后的 `social_analytics`）读取真实表现，并按三项指标决定下一轮只改哪一段：

- **前 3 秒留存偏低**：核心演示先不动，只淘汰当前钩子并补充 2 个新角度的 0–3s 钩子变体；
- **中段掉量明显**：用 `clip_snapshot` 排查演示段节奏是否拖沓或 UI 信息过密，裁剪冗余过渡，把视觉爽点前移；
- **完播不错但点击/转化偏低**：检查口播承诺与 App 实际落地页/付费墙是否一致，优先修正期望错配，再优化结尾 CTA 清晰度。

## 6. 最终汇报模板

汇报时严格区分「策划与校验通过」「可编辑工程就绪」「成片已导出」「已发起发布」四种状态，明确列明：
- 本次模式、制作档位、引用的 2 至 4 条真实对标与投流风险提示；
- `validate_app_social_plan.mjs` 结果与 `clip_diagnostics` / `clip_snapshot` / `omnimux_speech_to_text` 实测摘要；
- 核心演示复用情况与已产出的钩子变体清单；
- 未执行或待用户确认的项（如未授权导出、未授权发布、缺少真实录屏等）。
