# 视频工具进阶参数透出规格（#1559）

## 假设

1. `omnimux-video` 的 `video_depth`、`video_reverse_prompt` 以及 `video_clean_region` 底层能力已经支持质量档/反转/并排对比、身份处理模式/商品道具替换与擦除方法（`auto`/`delogo`/`blur`），只需在 `omnimux-workflow` 补齐请求 Schema、透传、输入指纹、下游重试持久化与画布交互控件，即可让用户直接控制这些进阶参数。
2. 缺省不传任何可选新字段时，既有调用载荷、路由响应兼容性与所有存量单测行为保持不变；深度视频与提示词反推沿用画布原位锚定配置卡（`wf-video-anchor-card`），视频去字幕沿用单行暗房胶囊控条（`wf-video-sub-bar`）内联切换 `自动 / 擦除 / 模糊`，可兼顾零全屏遮罩打断与 `DESIGN.md` v3.0 视觉一致性。

## 证伪方式

1. 若 `video_depth`、`video_reverse_prompt` 或 `video_clean_region` 任一可选参数在非法值时未被服务端返回 400 `invalid-request`，或在缺省时改变了原有底层调用参数集合导致存量测试失败，即证伪向后兼容假设。
2. 若 `productOrPropSwap` 未经过控制字符清洗、长度限制与数据边界隔离就直接拼接进模型提示词，或修改 `identityMode` / `productOrPropSwap` 未改变 `computeAsyncVideoFingerprint` 指纹导致并发/缓存混淆，即证伪安全与指纹假设。
3. 若三个工具任一失败重试未重放创建时选择的进阶参数，或真实浏览器渲染下出现控件叠压、文字裁切、`390px` 窄屏溢出或命中宿主 `[class*="frame"]` 网格规则，即证伪交互与布局假设。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：仅在 `omnimux-workflow` 内透出三个既有本地/理解工具已经支持的可选参数，不改写 `omnimux-video` 与 `omnimux` 宿主边界，不新增第三方依赖，不破坏既有 API 与工具栏触发契约。

### 对标 1：本仓既有画布原位配置卡与单行暗房控条

- 来源：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoBreakdownModal.tsx`、`VideoElementReplaceModal.tsx`、`VideoCropBar.tsx`
- 固定版本：当前基准提交 `d23639948`
- 证据引用：`VideoBreakdownModal.tsx`（`useAnchorCardPlacement` 与 `.wf-video-anchor-card`）、`VideoCropBar.tsx`（`.wf-video-darkroom-bar` 单行胶囊预设切换）、`omnimux-video/src/engine/capabilities/depth.js`（`DEPTH_MODES`、`--invert`、`--side-by-side`）、`omnimux-video/src/understand/reverse.js`（`IDENTITY_MODES`、`productOrPropSwap`）、`omnimux-video/src/engine/capabilities/clean-region.js`（`VALID_METHODS`）
- 证据等级：source-read
- 借鉴点：深度视频与提示词反推在触发前需要选择 2 至 3 项参数，沿用紧贴源视频卡片右侧的 L2 原位配置卡，保留源画面预览与画布上下文；去字幕已经拥有贴底暗房操作条，直接在单行内增加 `自动 / 擦除 / 模糊` 三个等宽短胶囊，无需弹窗打断框选流。
- 不采用及原因：不采用居中全屏遮罩大弹窗承载深度视频或反推配置（会压暗遮挡源视频画面并割裂血缘感）；不在去字幕暗房条内新增第二行或下拉菜单（违反单行暗房胶囊收敛规范，增加点击路径）。
- 反面样本或已知限制：视口极窄（如 `390px`）时锚定配置卡会自动退化为居中浮层，需在窄屏下确保不发生横向溢出且按钮可点；`workflow-video-deconstruct` 技能输入中的 `productOrPropSwap` 属于用户输入文本，须以 JSON 字面量数据围栏隔离防提示词注入。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（在视频工具栏平铺多个子菜单项） | 改动文件最少 | 组合参数爆炸（质量 2 档 × 反转 2 态 × 并排 2 态 = 8 项），且无法输入商品替换文本 | 反推提示词的自由文本替换无法塞进菜单项 | 放弃 |
| 方案 B（锚定配置卡 + 单行暗房胶囊） | 复用既有视觉与定位原语，参数清晰可重试持久化，默认缺省零破坏 | 新增 2 个小弹窗组件与对应单测/样式/文案 | 窄屏需验证退化居中弹窗与暗房条换行不溢出 | 采用 |

### 证伪条件与最小验证

- 推翻条件：真实浏览器下 `390px` 窄屏横向溢出、锚定配置卡阻断画布操作、或任一存量契约测试（含 `videoDepth.test.mjs`、`videoReversePrompt.test.mjs`、`VideoCropAndSubtitleBar.test.mjs`）失败。
- 最小实验：先在独立 HTML 演示页验证三处控件在深浅双主题与窄屏下的密度与对比度，再落地组件并通过新增端到端契约测试 + 隔离 Chromium 实拍验收。
- 原创与许可证声明：全部实现为本仓原创，复用本仓既有 `VideoBreakdownModal` / `VideoCropBar` / `dsh-ui-kit` 令牌与组件规范，未复制任何第三方代码或视觉资产。

## 回归验证

- 输入范围：`video_depth`（`mode: 'fast' | 'quality'`、布尔 `invert` 与 `sideBySide`）、`video_reverse_prompt`（`identityMode` 含 `A`/`B`/`C` 别名、`productOrPropSwap` 含前置控制字符/空白与跨索引 160 的 Emoji 代理对）、`video_clean_region`（`mode: 'auto' | 'box'` 与 `method: 'auto' | 'delogo' | 'blur'`），以及去字幕控条在 `1280px`、`520px`、`481px`、`390px` 视口与 `350px` 宽视频卡片内的布局几何。
- 关键性质：缺省可选参数时既有底层载荷不变；`productOrPropSwap` 先清洗控制字符和孤立代理再按 UTF-16 安全截断至 160 字符并由 `JSON.stringify` 隔离；`VideoSubtitleRemoveBar` 在全部测试视口宽度下右边界与主确认按钮均留在卡片内且零横向溢出；`.wf-video-sub-bar__method--active` 含 `CanvasText` 兜底。
- 撤回与恢复实跑：此前未改时独立评审检出 `box` 模式在 `481px–565px` 存在溢出风险且 `buildVideoReversePromptInput` 先截断后清洗导致边界代理对缺陷；修复并补充 `VideoToolsAdvancedOptions.test.mjs` 后实跑 `node --test` 通过 8/8（含 `videoReversePrompt.test.mjs` 与 `VideoToolsAdvancedOptions.test.mjs`），隔离 Chromium 在 `1280`/`520`/`481`/`390` 四档宽度均通过边界校验。
- 兄弟路径排查：同源 `VideoCropBar` 已使用 `flex-wrap: wrap` 防止窄容器溢出；`VideoDepthModal` 与 `VideoReversePromptModal` 的初始 `estimatedWidth` 均同步对齐 `.wf-video-anchor-card` 的 `380px`；全量 `videoTools.css` 均未在含 `frame` 的类名上使用 `display: grid`。

