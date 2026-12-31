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

### 商品替换文本边界清洗

- 输入范围：`buildVideoReversePromptInput` 与 `parseReversePromptVideoRequest` 接收的 `productOrPropSwap` 字符串，覆盖前置控制字符、多余空白以及跨第 160 个 UTF-16 编码单元的 Emoji 代理对。
- 性质：先清洗控制字符并折叠空白，再按 UTF-16 安全截断至最多 160 个编码单元且不产生孤立代理字符，并经 `JSON.stringify` 隔离进技能输入。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/VideoToolsAdvancedOptions.test.mjs`
- 撤回后失败：运行 `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/tests/VideoToolsAdvancedOptions.test.mjs`（临时退回先截断再清洗逻辑），前置控制字符占用截断额度并切断末尾代理对，`cleaned.length` 断言失败。
- 恢复后通过：同一测试命令在当前修复代码上全部通过，退出码为 0。

### 去字幕控条宽度与框选模式换行

- 输入范围：`VideoSubtitleRemoveBar` 的 `auto` 与 `box`（`boxCount: 2`）模式，以及 `1280px`、`520px`、`481px`、`390px` 视口下的 `350px` 宽源视频卡片。
- 性质：控条始终不超出源视频卡片右边界，主确认按钮留在控条内部，无横向页面溢出，选中态文字具备 `CanvasText` 兜底。
- 原回归：`plugins/plugins/omnimux-workflow/tests/VideoCropAndSubtitleBar.test.mjs`
- 覆盖边界：原用例覆盖 `auto`/`box` 控条与设计规范令牌；本 PR 在 `VideoToolsAdvancedOptions.test.mjs` 补齐 `box` 模式方法切换，并在隔离 Chromium 实测四档宽度均无溢出（`barRightWithinCard: true`、`confirmWithinBar: true`、`overflow: false`）。

