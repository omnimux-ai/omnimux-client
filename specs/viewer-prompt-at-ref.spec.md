# 图像生成输入框 `@xxx` 自动适配素材卡槽引用（参考无限画布）

- Issue: #1672
- 模块: `plugins/plugins/omnimux-viewer`

## 问题背景

图像/视频生成输入框（`MediaViewerComposer`）当前使用普通 `<textarea>`，用户键入或粘贴 `@Image1`、`@图片1`、`@Video1`、`@音频1`、`@素材1` 等引用时只保留纯文本，不会随已填素材卡槽自动显示缩略图胶囊，也不支持键入 `@` 呼出当前参考素材候选菜单。无限画布（`omnimux-workflow`）已经具备完整的 `@` 引用解析、胶囊渲染、卡槽变更实时同步与提交编译模型；本次在 `omnimux-viewer` 内本地化实现同一套适配逻辑，零跨插件引用、零修改 `plugins/packages/client-shared`。

## 设计方案

1. **纯解析与编译层**（本地新建，不跨插件导入 `omnimux-workflow`）：
   - `prompt-ref-format.js`：解析中英文及全角 `＠` 槽位引用（排除邮箱与 `@ref[...]` 内部），按无限画布同款优先级解析（同模态 1-based 序号优先，无更小同模态引用时回退全局视觉序号，`@素材N` 按全局序号，`@文本N` 保持原文）；生成 `图片 1` / `视频 2` / `音频 3` 展示标签与零中点悬停标题；支持同时按全局序号与同模态序号生成联想检索别名。
   - `prompt-token-compiler.js`：从当前可见卡槽 `shownSlots` 与 `buckets` 构建稳定引用候选（`slot.type` 优先于原始 MIME `item.type`；`nodeId` 清洗 `:`/`[`/`]` 且当同槽 `item.id` 唯一时不含数组下标，确保删前卡时后卡引用平滑前移）；支持 Markdown 与胶囊切片双向解析、卡槽增删实时同步（尾删 `@ref[...]` 降级为 `@图片N`/`@视频N`/`@音频N`，前删剥离孤立引用并更新存活序号）与提交时编译为统一展示编号标签。
2. **输入与联想组件**：
   - `SlotPromptEditor.jsx`：基于受控 `contentEditable` 的原子胶囊编辑器，支持粘贴纯文本即时适配、闭合引用自动晋升胶囊（保留光标）、文件粘贴直通父级入槽、IME 安全、原子 `Backspace`/`Delete` 整块删除、`@` 触发候选菜单（排除邮箱）、以及失焦收尾晋升。
   - `SlotMentionPopover.jsx`：挂于 `document.body` 的不透明联想浮层（`z-index: 2147482650`，零 `backdrop-filter`），按文件名、展示标签与中英文别名筛选，支持键盘上下选择与回车/Tab 插入、空态「添加素材」入口，并协调在编辑器 `onKeyDown` 内拦截 `Escape` 避免误关外层全屏预览。
3. **集成与兼容**：
   - `MediaViewerComposer.jsx`：替换 `<textarea>` 为 `SlotPromptEditor`（保留 `className="omx-mv-prompt-textarea"`、`ref={promptRef}`、10 行自增高度与边框清理样式），监听 `slotReferences` 变更实时同步 `@ref[...]`，提交时编译提示词（未匹配引用与 `【...】` 原样透传）。
   - `MediaViewerTab.jsx` 与 `FullscreenImagePreview.jsx`：加固 `contentEditable` 可编辑元素判定（兼容 JSDOM）。
   - 完整保留 `#1659` 卡槽点击预览与 `#1626` 移除按钮正圆外角锚定。

## 假设

1. 根因是 `MediaViewerComposer.jsx` 使用纯 `<textarea>` 且缺少本地 `@` 解析/编译/联想层，无法将常见中英文引用映射到当前已填素材卡槽并在提交前统一编译。
2. 复用无限画布的引用优先级、原子胶囊结构、尾删降级/前删清理语义与提交编译契约，可在 `omnimux-viewer` 单插件内完成闭环，无需改动共享包或跨插件依赖。

## 证伪方式

1. 若有 1 张图时粘贴 `以 @Image1 为基础，用 @Image2 替换面部，保留【构图】`，`@Image1` 未变成缩略图胶囊 `图片 1`，或 `@Image2` 与 `【构图】` 被错误转换或出现阻断警告条，则解析与显示失败。
2. 若追加第 2 张图后 `@Image2` 未自动晋升为 `图片 2`，或删除第 2 张图后未回退为纯文本、尾删 `@ref[...]` 未降级为 `@图片2`，则实时同步失败。
3. 若混排图片、视频、音频卡槽时 `@素材1`、`@Video1`、`@音频1` 未分别渲染为 `图片 1`、`视频 2`、`音频 3`，或提交 `prompt` 泄漏原始 `@ref[...]` 字符串，则多模态适配与编译失败。
4. 若键入 `@` 未打开不透明 `.omx-mention-popover`（或含 `backdrop-filter`），键入 `user@image1.com` 误触发浮层，或全屏预览底部按 `Escape` 误关外层预览而非仅关联想浮层，则交互边界失败。
5. 若胶囊后按 `Backspace` 未整块原子删除，或深浅主题与 `390px` 窄屏出现横向溢出，或破坏既有 `#1659` 预览与 `#1626` 移除按钮回归，则验收失败。

## 免调研声明

本次直接参考仓内既有无限画布（`plugins/plugins/omnimux-workflow`）的 `@` 引用适配实现进行单插件本地化复用，不引入新运行时依赖，不修改 `plugins/packages/*` 公共包导出或跨插件协议，不涉及安全边界或桌面壳打包，豁免外部开源调研。

## 回归验证

### 动态新增卡槽时紧随中文标点的引用未晋升胶囊

- 输入范围：图像生成输入框包含 `以 @Image1 为底，融合 @Image2，保留【构图】`，初始仅 1 张参考图，随后动态追加第 2 张参考图并移除第 2 张参考图；同时覆盖混排图片/视频/音频、`user@image1.com` 邮箱、候选浮层选择、原子退格、`390px` 窄屏与全屏预览底部按 `Escape`。
- 性质：中文/ASCII 标点不得被误判为进行中的 `@` 联想查询；卡槽增删后匹配的槽位引用须实时晋升或降级，且外部值重建后不得残留联想浮层；全屏预览内 `Escape` 仅关闭联想浮层。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/prompt-at-ref.e2e.test.js`
- 撤回后失败：在内存临时移除 `SlotPromptEditor.jsx` 中 `AT_TRIGGER_RE` 的中英文标点排除字符类后，运行 `node --test plugins/plugins/omnimux-viewer/src/media-viewer/prompt-at-ref.e2e.test.js` 返回退出码 1，失败于 `AssertionError [ERR_ASSERTION]: afterAddImg2: 胶囊数量不符 (1 !== 2)`。
- 恢复后通过：恢复同一处实现并运行同一命令，全部 10 项真实 Chromium 断言通过，退出码为 0。
- 兄弟路径排查：已同步排查全角 `＠` 触发、邮箱本地部分、未匹配 `@Image9`、`【分节标题】`、尾删/前删卡槽同步与 `FullscreenImagePreview` 嵌套键盘关闭链路；相关单测与既有卡槽预览/移除锚点回归一并复验。

## 旧标准变更

因 `MediaViewerComposer` 输入框由原生 `<textarea>` 升级为支持内联缩略图胶囊的 `contentEditable` 原子编辑器 `SlotPromptEditor`（沿用 `.omx-mv-prompt-textarea` 类名），既有 DOM 测试中的元素选择器与文本读写属性需由 `'textarea'` / `.value` 等价迁移为 `.omx-mv-prompt-textarea` / `.textContent`；原业务断言语义保持不变（经 PR #1676 先行静态化 `media-mime-selection.test.js` 动态循环用例后再逐条声明）。

- `plugins/plugins/omnimux-viewer/src/media-viewer/flow-alignment.dom.test.js` :: `↑/↓ 在单图模式切换素材，输入框聚焦时不拦截`
  - 原断言与理由：原代码以 `document.querySelector('textarea')` 定位输入框并聚焦；升级为 `contentEditable` 后需改为 `.omx-mv-prompt-textarea`。
  - 新期望与证据：保留聚焦输入框时 `↑/↓` 不切换素材的完整断言；`omnimux-viewer` 测试套件通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-mime-selection.test.js` :: `#3278 known MIME sources still follow the real picker and existing whitelist`
  - 原断言与理由：顶层辅助函数 `withProduction` 原通过 `HTMLTextAreaElement.prototype.value` 与 `textarea` 读写草稿并断言 `target.value === value`；升级后改为 `.omx-mv-prompt-textarea` 与 `textContent`。
  - 新期望与证据：保留白名单筛选与草稿一致性断言；`media-mime-selection.test.js` 8/8 通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-mime-selection.test.js` :: `#3278 known type mismatches and size limits still refuse selection without touching the original image`
  - 原断言与理由：同上，共用 `withProduction` 中的 `.omx-mv-prompt-textarea` / `textContent` 适配器。
  - 新期望与证据：保留类型不匹配与超限拦截断言；`media-mime-selection.test.js` 8/8 通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-mime-selection.test.js` :: `#3278 native local selection with an empty file type uses the copied filename but rejects an unnamed format`
  - 原断言与理由：同上，共用 `withProduction` 中的 `.omx-mv-prompt-textarea` / `textContent` 适配器。
  - 新期望与证据：保留本地空 MIME 按扩展名判定与草稿不变断言；`media-mime-selection.test.js` 8/8 通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-mime-selection.test.js` :: `#3278 production picker does not borrow the target image slot for missing or generic type`
  - 原断言与理由：同上，共用 `withProduction` 中的 `.omx-mv-prompt-textarea` / `textContent` 适配器。
  - 新期望与证据：保留缺失/泛类型拒选与草稿不变断言；`media-mime-selection.test.js` 8/8 通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-mime-selection.test.js` :: `#3278 production picker rejects unknown audio without changing the draft or existing item`
  - 原断言与理由：同上，共用 `withProduction` 中的 `.omx-mv-prompt-textarea` / `textContent` 适配器。
  - 新期望与证据：保留未知音频拒选与草稿不变断言；`media-mime-selection.test.js` 8/8 通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-mime-selection.test.js` :: `#3278 production picker rejects unknown image without changing the draft or existing item`
  - 原断言与理由：同上，共用 `withProduction` 中的 `.omx-mv-prompt-textarea` / `textContent` 适配器。
  - 新期望与证据：保留未知图片拒选与草稿不变断言；`media-mime-selection.test.js` 8/8 通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-mime-selection.test.js` :: `#3278 production picker rejects unknown video without changing the draft or existing item`
  - 原断言与理由：同上，共用 `withProduction` 中的 `.omx-mv-prompt-textarea` / `textContent` 适配器。
  - 新期望与证据：保留未知视频拒选与草稿不变断言；`media-mime-selection.test.js` 8/8 通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/slot-multiselect-contract.test.js` :: `提交物化链路与边界防护：支持 HEIC/HEIF/AVIF/TIFF 与桌面超 5MB 大图流式直通，拒绝 UNC/NUL 路径并拦截同帧重复多选与异步过期上传`
  - 原断言与理由：原代码用 `HTMLTextAreaElement.prototype.value` 向 `textarea` 写入提示词；升级后改为 `.omx-mv-prompt-textarea` 与 `textContent` 触发 `input` 事件。
  - 新期望与证据：保留多选物化与提交边界断言；`slot-multiselect-contract.test.js` 通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/slot-multiselect-contract.test.js` :: `桌面端桥接本地多选视频映射为 local-file 流式地址成叠卡并可提交；纯浏览器无路径桥接维持拦截`
  - 原断言与理由：同上，升级后改为 `.omx-mv-prompt-textarea` 与 `textContent` 触发 `input` 事件。
  - 新期望与证据：保留桌面端桥接多选视频叠卡与提交断言；`slot-multiselect-contract.test.js` 通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/prompt-library.e2e.test.js` :: `E2E: prompt library loads through Hub dispatcher, filters, previews, syncs composer, switches on media, and recovers from failure`
  - 原断言与理由：#1645 新增的提示词库端到端用例原读取 `.omx-mv-prompt-textarea?.value` 且 esbuild 仅排除 `react-dom/` 子路径；升级为 `contentEditable` 后改读 `?.textContent` 并补全 `react-dom` 外部解析。
  - 新期望与证据：保留弹窗复用提示词与快捷填充同步文本、模式与模型的完整断言；`prompt-library.e2e.test.js` 通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/session-highlights-lineage.e2e.test.js` :: `E2E (Real Chromium): Highlights gallery, lineage drawer, View in chat, reuse prompt & sanitized share export`
  - 原断言与理由：原代码查询 `textarea.omx-mv-prompt-textarea` 并读取 `.value`；升级为 `contentEditable` 后改为 `.omx-mv-prompt-textarea` 与 `.textContent`（同步覆盖 `test-support/slot-card-preview/slot-card-preview-qa.mjs`、`test-support/media-generation-3054/journey.mjs` 与 `app/dsh-desktop-next/e2e/golden/core-preview-stages.spec.ts` 同类选择器迁移）。
  - 新期望与证据：保留复用提示词回填与脱敏导出分享页的全部断言；真实 Chromium `session-highlights-lineage.e2e.test.js` 通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/preview-frame-chrome.e2e.test.js` :: `E2E: 图像生成右侧预览图零黑边、无外围浅灰光晕、12px真圆角与动态输入框避让`
  - 原断言与理由：原代码通过 `HTMLTextAreaElement.prototype.value` setter 注入 6 行文本与清空；升级为 `contentEditable` 后改为写入 `textContent` 并派发 `input` 事件。
  - 新期望与证据：保留多行撑高动态避让与亮暗/窄屏几何断言；真实 Chromium `preview-frame-chrome.e2e.test.js` 通过。
- `plugins/plugins/omnimux-viewer/src/media-viewer/fullscreen-image-preview.e2e.test.js` :: `E2E: 全屏顶层预览命中、标注合成、打点评论与就地编辑闭环 (Issue #1131)`
  - 原断言与理由：原代码通过 `.omx-mv-prompt-textarea.value` 与 `HTMLTextAreaElement.prototype.value` setter 读写；升级为 `contentEditable` 后改为 `.textContent` 并派发 `input` 事件（该文件另存既有未修改的导出导入问题，未在本任务越界改动）。
  - 新期望与证据：保留打点前缀同步与编辑提交断言语义。
