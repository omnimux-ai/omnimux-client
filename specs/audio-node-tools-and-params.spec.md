# 音频节点工具栏与契约语音参数

关联 Issue：#1428

## 目标与边界

本任务补齐 OmniMux 无限画布音频节点顶部悬浮工具栏与基于契约的语音生成参数，覆盖 P1 队列最后一项：

1. **音频节点顶部悬浮工具栏**
   - **转文字**（级联菜单）：`提取 SRT 字幕`、`提取纯文本`、`识别语种与转写`（`verbose_json`，卡片内明确展示识别出的语种与时长；未返回语种时显式标注「未返回语种」）。
   - **人声分离**（级联菜单，单次本地 `audio_stems` 执行）：`分离人声与伴奏`（输出两张纵向无重叠音频卡片）、`提取人声`、`提取伴奏`。
   - **声音克隆**：从实时目录动态发现支持 `voice_clone` 且含音频输入槽的可用模型（零硬编码模型 ID），创建未提交草稿节点并固定绑定音频输入槽（不自动发起付费调用）。
   - **对口型**：保留现有入口。
   - **更多 -> 音频翻译**：配置弹窗选择源语种（自动或指定）、18 种目标语种及输出格式（纯文本或 SRT 字幕），串联 `speechToText` 与 `textComplete` 生成独立下游文本节点。
2. **契约驱动的语音与音频生成参数**
   - 在 `plugins/plugins/omnimux/src/catalog/specs/audio-models.yaml` 的 `indextts-2` -> `voice_clone` 操作下补充已文档化的三个情绪向量参数：`emo_happy`、`emo_sad`、`emo_angry`（`number`，区间 `[0, 1]`，步长 `0.1`，无合成默认值，不泄露至 `text_to_speech`）。
   - 底部栏按当前模型与操作声明条件渲染：`纯音乐`（`instrumental`）、`语速`（`speed`）、`格式`（`format` / `outputFormat`）、`情绪` 滑块浮层（`emo_happy` / `emo_sad` / `emo_angry`）。
   - 保留 Issue #763 全部不变量（不恢复已下线的 `AudioTriggerBar` / `AudioParamPopover`）。
3. **明确边界**
   - 当前上游云端音频模型契约未声明 `volume`（音量）与 `pitch`（音调）字段，且启用未知字段拒绝策略；本任务不捏造未声明的云端参数。
   - `emo_control_method` 仅保留已文档化值「与音色参考音频相同」，不虚构未记录枚举值。
   - 不修改 `plugins/plugins/omnimux-video/` 及 `plugins/plugins/omnimux/src/media/mount.js` Agent 工具注册表，不扩大工具上下文预算。
   - 音频派生本地导入节点（`speech_to_text`、`audio_separate_stems`、`audio_translate`）与源音频节点之间的连线为非执行溯源边，不阻塞或反向触发源音频执行。

## 假设

1. 本地 `omnimux-video` 的 `audio_stems` 能力可接收 `audioUrl` 并在一次推理中产出 `vocals.wav` 与 `music.wav`，无音轨时返回 `no_audio_stream: true`。
2. 网关/中枢 `speechToText` 接缝已支持 `srt`、`text`、`verbose_json` 及可选 `language` 参数。
3. 网关/中枢 `textComplete` 接缝可用于将转写文本/SRT 翻译为目标语种，且严格校验 JSON 输出，禁止静默回退原文。
4. `indextts-2` 的 `voice_clone` 通道支持可选 `emo_happy`、`emo_sad`、`emo_angry` 数值参数；未设置时必须省略字段而非强转 `0`。
5. 远端 CI runner 不保证预装 `ffmpeg`、`python` 或 `onnxruntime`，因此本任务新增单测均使用确定性替身且零跳过。

## 证伪方式

- 若 `gateway-contract.js` 叠加网关 v2 契约后丢失 `voice_clone` 操作级 `emo_*` 参数或泄露至 `text_to_speech`，则 `verify:model-contracts` 或定向单测将失败。
- 若 `audioParamsIntegration.test.mjs` 的 Issue #763 契约被破坏，则定向单测立即报错。
- 若 `audioStems` 对 `both` 模式调用两次 `audio_stems`、未清理临时目录、未拒绝逃逸路径/远程内网 URL 或未将无音轨映射为 422，则 `audioStems.test.mjs` 将失败。
- 若 `audioTranslate` 在缺失 `textComplete` 时仍调用 `speechToText`、在翻译失败时静默返回原文、或未保留 SRT 时间戳结构，则 `audioTranslate.test.mjs` 将失败。
- 若 `voice-clone` 快捷入口在目录无可用模型时仍创建节点，或创建后自动提交付费任务，则对应契约与规划器单测将失败。
- 若音频派生溯源边被错误纳入执行子图依赖闭包，则 `subgraph.test.mjs` 将失败。

## 开源对标与方案决策

- **触发等级**：L2-Light（跨中枢参数投影与画布多工具编排，复核既有架构模式即可收敛）。
- **工具栏层级（对标 LibTV 交互习惯）**：高频转写与本地人声分离采用顶栏级联下拉菜单，低频多语种音频翻译收纳至「更多」并弹配置弹窗；即点即出结果的工具（转文字、人声分离）走 `immediate` 独立派生节点，需补文稿或确认模型的任务（声音克隆、对口型）走 `configure-before-run` 未提交草稿节点。
- **人声分离单次执行**：`both` 模式仅调用一次 `audio_stems`，同时落盘并创建人声与伴奏两张纵向无重叠节点，避免重复推理耗费用户 CPU。
- **音频翻译两段式串联**：中枢当前无 `/v1/audio/translations` 端点，复用现有 `speechToText` + `textComplete` 两段式接缝（与已合入的 `videoDubbing` 同构），先做双接缝可用性校验再执行。
- **契约驱动底部语音参数**：新增轻量 `AudioSpeechControls`，仅在当前模型/操作声明对应参数时渲染胶囊，既不恢复 Issue #763 已下线的旧浮层，又避免硬编码模型 ID。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs` :: `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 25 个工具栏派生操作并满足统一契约`
  - 原断言：校验 `TOOLBAR_DERIVED_ACTION_REGISTRY.length === 25` 与 `ids.size === 25`。
  - 变更理由：本次新增 `audio_separate_stems` 与 `audio_translate` 两个立即派生工具栏操作，总派生操作数由 `25` 增至 `27`。
  - 新期望证据：更新后的 `toolbarDerivedTaskContract.test.mjs` 校验全部 `27` 个派生操作均满足 `always-create`、`buttonShowsTaskStatus: false`、`sourceNodeMutation: 'none'` 与 `immediate` 契约，且全部通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/mediaNodeModeMutualExclusion.test.mjs` :: `TC-MEDIA-MUTUAL-06: 已导入媒体节点（视频/音频）必须完整保留核心下游工具（内容拆解/分镜表/语音识别）`
  - 原断言：在 `MaterialNode/index.tsx` 内匹配 `actions.push((?:saveFileAction,\s*)?chat)` 与 `canRunSpeechToText`。
  - 变更理由：音频节点顶部工具栏逻辑已拆分至 `AudioTools/useAudioNodeTools.tsx`，`MaterialNode/index.tsx` 不再内联 `canRunSpeechToText` 与 `actions.push(saveFileAction, chat)`。
  - 新期望证据：更新后的用例校验 `MaterialNode/index.tsx` 挂载 `useAudioNodeTools(` 且保留 `return [saveFileAction, chat]` 回退分支，并在 `AudioTools/useAudioNodeTools.tsx` 中校验 `canRunSpeechToText` 与 `actions.push(saveFileAction, chatAction)`，全部 11/11 通过（零跳过）。

## 回归验证

### 音频外链 SSRF 拦截与 host-kit 复用
- 输入范围：公网 HTTP(S) 域名与公网 IPv6 字面量，以及 25 类被拦截地址（IPv4 回环/私网/链路本地/CGNAT/未指定地址、`::`/`::1`/`fc00::/7`/`fe80::/10`、IPv4 映射与兼容 IPv6 含 hex 规范化形态、内嵌凭据与 `file://`）
- 性质：非公网、携带凭据或非 HTTP(S) 的音频地址一律返回 `false`，且复用 `@omnimux/host-kit` 的 `isPrivateHostname` 不重复实现分类器
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/media/resolveSafeAudioSource.test.mjs`
- 撤回后失败：初版手写 `host === '::ffff:127.0.0.1'` 在 WHATWG URL 将其规范化为 `::ffff:7f00:1` 后失效，实测 11 项绕过向量均返回 `true`；改为自建 IPv6 展开函数后又被 CI `verify-host-kit-bundles` 阻断
- 恢复后通过：复用 `lib/host-kit.js` 的 `isPrivateHostname` 后，`verify:host-kit` 13/13 消费方通过，`resolveSafeAudioSource.test.mjs`、`audioStems.test.mjs` 与 `audioTranslate.test.mjs` 8/8 通过（0 跳过）

### 人声分离失败卡就地重试与翻译弹窗不透明样式
- 输入范围：`MediaCardBody.tsx` 的音频失败态渲染、`AudioTranslateModal.tsx` 弹窗外框与 `planAudioStemsDownstream.ts` 派生布局
- 性质：`audio_separate_stems` 失败卡片暴露 `onRetry`（「重新生成」）并就地恢复而不重复建卡；音频翻译弹窗使用不透明共享浮层外框
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/AudioTools/AudioToolsUi.test.mjs`
- 撤回后失败：修改前隔离浏览器实测复现翻译弹窗全透明（`rgba(0, 0, 0, 0)`）、两张失败分轨卡均无「重新生成」按钮以及 `y=300` 与高文本兄弟卡重叠
- 恢复后通过：修复并重建后复测确认弹窗为实色 `rgb(255, 255, 255)`、两张失败卡均显示「重新生成」且就地恢复为 `ready`，`AudioToolsUi.test.mjs` 3/3 通过（0 跳过）

### 音频参数胶囊激活态 Token 回归
- 输入范围：`theme/videoTools.css` 中新增 `.wf-audio-ctl-pill.is-active` 背景色规则
- 性质：新增 CSS 仅消费现存设计系统语义 Token，不使用 `--omnimux-accent-soft` 或 `--omnimux-accent-text`
- 原回归：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoRetimeModal.test.mjs`
- 覆盖边界：校验 `VideoRetimeModal` 章节起至文件末尾全部 CSS 规则不含旧 Token、裸色或 `backdrop-filter`；已修正 `.wf-audio-ctl-pill.is-active` 为 `--omnimux-accent-container` 后 3/3 通过，原测试未修改
