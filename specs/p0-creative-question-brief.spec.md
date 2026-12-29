# 规格：创作提问卡片升级与离屏等你确认悬浮岛

## 背景与目标

底座通用提问工具 `ask_user_question` 仅支持纯文本选项列表与 `{ selected, custom }` 返回值。在电商与短视频创作场景中，用户常需对照视觉参考方案进行选择，并直接从商品库、资产库或本地文件挂载出镜参考图；当用户向上翻看历史消息时，底部的待确认卡片容易被忽略。

本规格定义 P0-3 能力，全部落在 `plugins/plugins/omnimux/` 内，零修改只读底座 `app/deepseek-harness/`：
1. 注册领域工具 `omnimux_ask_creative_brief`（归入 `workbench` 常驻域），支持 `options[].preview`、`options[].previewAssetId`（仅限 `mediaResolver` 或受管安全 URL，禁原始本地路径）、`allowMaterialPick`。
2. 客户端新建 `CreativeQuestionComposer.jsx`（`conversation.composer` `priority: 0`），复用既有 `AssetPickerModal` / `ProductPickerModal` 与本地上传入口，提交结构化 `{ selected, custom, attachments }`。
3. 新建 `NeedsYouIsland.jsx`，通过 `IntersectionObserver` 监听活跃的审批/提问卡 DOM，仅在卡片滚出视口时显示底部紧凑悬浮岛，点击平滑滚动并聚焦确认卡。

## 接口与行为契约

1. 新增工具 `omnimux_ask_creative_brief`：同步更新 `plugins/plugins/omnimux/src/tools/domains.js`、`dsh.manifest.json` 与 `plugins/docs/contracts/plugin-agent-tools-inventory.md`，并具备完整 `output { schema, render }` 契约。
2. 预览图安全边界：仅允许受管预览 URL 或 `mediaResolver` 解析句柄，拒绝向前端透出未经鉴权的本机绝对路径。
3. `NeedsYouIsland.jsx` 不展示冗余说明或装饰徽章，滚回视口或提交完成后立即隐藏。

## 假设

假设 `omnimux_ask_creative_brief` 归入常驻 `workbench` 域后可被 `omni-agent` 随时按需调用，且既有 `AssetPickerModal` 与 `ProductPickerModal` 可在不破坏主输入框态的前提下被提问卡片复用并返回受管实体引用。

## 证伪方式

如果出现以下任一现象即证伪上述假设：1) `corepack pnpm --dir plugins run verify:tools` 或 `test:agent-tools` 报错未登记或缺少 `output` 契约；2) 预览图地址暴露本机原始路径；3) 确认卡在视口内时悬浮岛仍误显示遮挡消息。可通过 `verify:tools`、`test:agent-tools` 与组件/E2E 交互测试验证。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：新增跨 Host 与 Client 的 Agent 工具契约 `omnimux_ask_creative_brief` 并更新 `dsh.manifest.json` 与工具契约清单，严禁修改 `app/deepseek-harness/`，严禁泄露本机原始路径。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：42cdd4c72（另核对 GitHub 主干 3ae3ba04cf2a4c9b06638d701617ebb68f1a9f56）
- 证据引用：原生提问与待办提示模块（`native-chat/prompts/`）
- 证据等级：source-read
- 许可证核验：MIT 许可证，仅吸收结构化提问与离屏待确认提示交互，未复制代码
- 借鉴点：在需要用户补充决策时保持主对话流清晰，离屏时通过轻量悬浮入口快速定位待确认卡片。
- 不采用及原因：不改造 DSH 通用 `ask_user_question` 协议以保持底座只读与通用兼容。
- 反面样本或已知限制：纯文本选项在风格与构图决策上信息密度低，容易导致多次返工。

### 对标 2：omnimux-client 现有素材选择器与工具清单基线

- 来源：omnimux-client（`plugins/plugins/omnimux/src/client/pickers-chunk.js` 与 `plugins/docs/contracts/plugin-agent-tools-inventory.md`）
- 固定版本：c37aeb01f
- 证据引用：`plugins/plugins/omnimux/src/client/pickers-chunk.js`、`plugins/plugins/omnimux/src/tools/domains.js`
- 证据等级：source-read
- 许可证核验：本仓自有 MIT 代码
- 借鉴点：直接复用 `AssetPickerModal`、`ProductPickerModal` 与 `pickers-chunk` 懒加载机制，避免增大主包体积。
- 不采用及原因：不把视觉选择器硬塞入通用文本提问卡，以免影响非创作类代码与检索任务。
- 反面样本或已知限制：新增工具若不同步更新 `domains.js`、`dsh.manifest.json` 与 `plugin-agent-tools-inventory.md`，会被工具契约门禁拦截。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：继续使用底座 `ask_user_question` 纯文本选项） | 零新工具开发 | 不支持视觉预览图与直接绑定商品/资产，创作对齐仍需多次跳转 | 涉及风格构图或出镜商品确认时无法直观预览与关联实体 | 放弃 |
| 方案 B（推荐方案：领域工具 `omnimux_ask_creative_brief` + `CreativeQuestionComposer` + `NeedsYouIsland`） | 一次确认同时回传视觉方向与受管参考素材，离屏可一键定位 | 需同步维护工具契约清单与懒加载分包 | 预览资产失效时须显式展示占位失败态而非破图或静默跳过 | 采用 |

### 证伪条件与最小验证

- 推翻条件：`omnimux_ask_creative_brief` 未通过 `verify:tools` / `test:agent-tools`，或与 `CreativeQuestionComposer` 的双向取消/超时清理存在悬挂状态。
- 最小实验：通过工具 Schema 校验与前端选择器挂载单测，核查视觉预览放大、商品/资产引用回传及离屏悬浮岛显隐逻辑。
- 原创与许可证声明：全部实现为本仓原创代码，未复制第三方源码或资产。

## 旧标准变更

- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers media, text, identity, attachments, and catalog seams in a stable order`
  - 原断言：默认无官方挂载时的 `names` 列表不含 `omnimux_ask_creative_brief`。
  - 必须改的理由：新增归属 `workbench` 常驻域的创作确认卡工具 `omnimux_ask_creative_brief`。
  - 新期望证据：隔离 `DSH_HOME` 下 `apply.test.js` 15/15 通过，且 `verify:tools` 与 `registry:build` 均为 238/238。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers all 56 tools and every provided seam by default`
  - 原断言：`assert.equal(names.length, 57)` 且未断言 `omnimux_ask_creative_brief`。
  - 必须改的理由：中枢默认注册工具新增 `omnimux_ask_creative_brief`。
  - 新期望证据：更新为 `assert.equal(names.length, 58)` 并断言包含 `omnimux_ask_creative_brief`，测试通过。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `disables all gated capabilities when gate.enabled is false`
  - 原断言：`assert.equal(names.length, 6)`。
  - 必须改的理由：`omnimux_ask_creative_brief` 不依赖远程网关门控，关闭门控时仍作为本地常驻工具注册。
  - 新期望证据：更新为 `assert.equal(names.length, 7)`，测试通过。
- `plugins/plugins/omnimux/src/auth/http-routes.test.js` :: `apply mounts auth routes when webServer arrives through inject`
  - 原断言：`paths` 数组不包含 `/omnimux/creative-briefs/pending` 与 `/omnimux/creative-briefs/`。
  - 必须改的理由：本需求在 `http-wiring.js` 中挂载了带鉴权的创作确认卡接口 `GET /omnimux/creative-briefs/pending` 与 `POST /omnimux/creative-briefs/:id/resolve`。
  - 新期望证据：按实际挂载顺序补入 `exact:/omnimux/creative-briefs/pending` 与 `prefix:/omnimux/creative-briefs/`，`http-routes.test.js` 12/12 通过。

## 回归验证

### 创作提问卡与悬浮岛 UI01/UI04 及 IconButton 导出对齐

- 输入范围：`plugins/plugins/omnimux/src/client/creative-question/CreativeQuestionComposer.jsx`、`NeedsYouIsland.jsx` 中的全部按钮控件、关闭图标以及 `dsh-ui-kit` 模块导出引用。
- 性质：新增客户端视图全部消费 `dsh-ui-kit` 的 `Button` / `IconButton` 与内联 SVG 矢量图标（零原生 `<button>`、零 Unicode `×` 字符），且 `IconButton` 从导出该符号的 `dsh-ui-kit` 主入口引入，使 `build:all` 与 `scan-ui-gates` 均通过。
- 原回归：`plugins/scripts/scan-ui-gates.test.mjs`
- 覆盖边界：原回归在 CI（run `52512894227`）捕获 `UI01`（7 处原生 `<button>`）与 `UI04`（2 处 `×` 字符），改用 `Button` / `IconButton` 与内联 SVG 后退出码为 0（0 严重违规）；`IconButton` 子路径导出缺失由 `omnimux` 构建阶段 esbuild 拦截，修正为 `dsh-ui-kit` 主入口后 `build:all` 15/15 通过；真实桌面浏览器视觉仍需在隔离 Dev 环境复核。
