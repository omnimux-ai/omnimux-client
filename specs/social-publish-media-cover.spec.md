# 规格：内容发布页「添加素材」卡槽与视频封面双卡优化 (Issue #898 / #901 / #906)

## 背景与目标

当前 `omnimux-social` 内容发布工作区（`PublishComposer.jsx` / `PublishHubTab.jsx`）已完成以下升级与交互收敛：
1. **「添加素材」与卡槽托盘统一交互（Issue #901 / #906）**：右上角提供「添加素材」主入口及计数，弹出官方 `Menu` 让用户显式选择「本地选择」或「资产库」；下方 `.omnimux-social-dropzone` 空态收敛为居中拖拽托盘，已添加素材时去除多余外层框线与内边距，让媒体卡与下方封面卡保持整齐左对齐。
2. **视频与封面双卡视觉对齐及视频播放预览（Issue #906）**：已填充的视频卡片与封面卡片统一采用 `136 × 176` 深色展示画布与完整比例适应（`object-fit: contain`），视频卡内置居中播放按钮唤起 `ModalDialog` 视频预览播放器，封面卡使用底部半透明深色压条展示状态/尺寸。

本规格覆盖从前端交互、纯状态与裁剪数学模块、资产库弹窗复用、草稿持久化、Agent 工具参数，到平台适配器安全上传的端到端交付。

### 明确范围
1. **「选择素材」→「添加素材」与统一卡槽交互**：
   - 标题行左侧为「素材文件」，右侧展示按模式统计的实时数量（`已添加 {n} 个视频` / `已添加 {n} 张图片`）与「添加素材」（`Add Media`）触发按钮：空态时为 `primary` 主色按钮，已有素材后降为 `outline` 描边按钮，导入中显示 `loading` 状态。
   - 点击按钮弹出官方 `Menu`（`@deepseek-ai/dsh-client-ui-primitives`），提供两个来源项：
     - **本地选择**：沿用既有原生桌面文件选择 / 浏览器 `<input type="file">` 上传链路。
     - **资产库**：打开复用的 OmniMux 资产库选择器弹窗。
   - 下方虚线卡槽（`.omnimux-social-dropzone`）不再绑定点击弹本地文件，也不使用 `role="button"` 或 `cursor: pointer`，避免点击卡槽绕过「资产库」；保留 `<input type="file" data-media-file-input="true">` 位于卡槽 DOM 首位以维持既有上传契约。
   - 虚线卡槽支持基于计数的无闪烁文件拖放（`dragDepthRef` 防子元素穿透闪烁）：
     - 空态（`data-filled="false"`）：居中展示「点击上方「添加素材」按钮添加，或拖拽素材到此」与支持格式说明，视觉节奏与下方「封面」空态对齐。
     - 已填充态（`data-filled="true"`）：去除外层多余框线与内边距，视频模式下呈 `136 × 176` 深色画布完整展示视频（含居中播放按钮点击弹出 `ModalDialog` 预览播放器、右上角移除按钮及底部文件名/大小半透明压条），图文模式保留多图网格与排序操作；拖拽悬停时由 `.omnimux-social-dropzone-drag-overlay` 提供不引起布局跳动的虚线边框与居中浮层提示（视频模式「松开以替换视频」、图文模式「松开以添加图片」）。
   - 仅当已选择至少 1 个发布账号且当前缺少必需媒体时展示底部 `data-media-requirement="true"` 缺项提示，0 账号空草稿时不提前渲染红色/琥珀色校验报错。
2. **复用现有资产库弹窗**：
   - 复用 `dsh-ui-kit/picker-primitives` 导出的 `MediaPickerDialogBase`（搭配 `dsh-ui-kit` 的 `ModalDialog` 与 `Button`），数据源自 `GET /omnimux/assets/library` 与预览路由 `/omnimux/assets/library/preview`。
   - 遵循统一 1016px（6 列 156px 微卡 + 16px 间距）选择器结构：`Tab-as-Header` 资产分类页签（全部、角色、场景、风格包、道具、知识包、自定义）、左侧标签过滤胶囊（无标签时回退格式提示）+ 右侧搜索框、6 列 `PickerCard`。
   - 按目标用途精确过滤兼容后缀（视频仅 `.mp4/.mov/.webm/.m4v` 且单选；图文/封面仅 `.jpg/.jpeg/.png/.webp`，图文多选、封面单选），并在选中确认后优先走 `stagePublishMedia({ sourcePath })`，路径不可用或校验拒绝时回退拉取同源预览流经 `uploadPublishMedia(file)` 落入 `media-store`。
3. **视频封面选择（「封面」区块，仅视频模式显示）**：
   - 位于「素材文件」下方，包含两态分段开关：**默认封面** / **自定义封面**。
   - **默认封面**：
     - 未添加视频时显示简洁虚线空态（提示先在上方添加视频，系统将自动裁剪视频首帧为封面）。
     - 添加视频后通过离屏 `<video>` + `<canvas>` 自动提取首帧并上传到 `media-store` 作为 `autoCover`；封面卡统一采用 `136 × 176` 深色画布与 `object-fit: contain` 完整展示（底部深色压条展示 `自动首帧`），右侧简洁展示尺寸与「剪裁封面」按钮支持平滑切换剪裁至「自定义封面」。若视频解码失败，展示可重试状态及视频缩略兜底。
     - 异步提取受 `AbortController`、`draftEpochRef` 及目标作用域保护，切换账号、模式或替换/删除视频时取消并丢弃过期回执。
   - **自定义封面**：
     - 左侧封面预览卡片（`暂无封面` 空态，或预览图 + 右上角移除按钮 + 尺寸标签），右侧 4 按钮操作栈：**剪裁封面**（无自定义封面时禁用）、**本地选择**、**资产库**（单选图片）、**从视频截取**（无视频时禁用）。
     - 「剪裁封面」弹窗支持自由、3:4、4:3、16:9、1:1 比例预设、拖拽移动/四角缩放选框、重置与实时像素尺寸预览，应用后生成裁剪图上传落库。
     - 「从视频截取」弹窗支持播放/暂停、时间轴滑块、微调步进（`-1s`、`-0.1s`、`首帧`、`+0.1s`、`+1s`）及当前帧设为封面。
     - 仅在自定义封面激活且当前目标账号包含不支持自定义封面的平台（TikTok / Instagram / Facebook / X）时，展示简洁单行不支持提示。
4. **端到端数据与适配器打通**：
   - `publish-draft-state.js`、`records-store.js`、`orchestrator.js`、`src/index.js`（`social_publish_manage`）及 `plugins/docs/contracts/plugin-agent-tools-inventory.md` 同步支持 `coverMode`（`'default' | 'custom'`）、`coverHash`、`coverPath` 与 `record.cover`（校验封面必须为图片，非图片抛出 `media-invalid`）。
   - `PublishWorkThumb` 与 `PublishRecordDrawer` 优先展示已关联封面。
   - `douyin`、`xhs`、`kuaishou`、`wechat-channels`、`bilibili`、`youtube` 适配器及 `common.js`（`uploadStagedCover`）支持自定义封面 best-effort 上传，并在调用 `setFileInputFiles` 前强制校验目标 `<input type="file">` 的 `accept` 包含图片类型，绝不误覆盖视频上传框。

### 非目标
- 不跨插件私自导入 `omnimux` 内部源码（遵守 `verify-plugin-boundaries.mjs`）。
- 不修改 DSH 官方宿主包或 `deepseek-harness/`。
- 不在图文模式或纯文本模式下渲染「封面」区块。

## 既有先例与设计对齐
- 共享选择器原语与样式契约：`dsh-ui-kit/picker-primitives`（`MediaPickerDialogBase`）与 `dsh-ui-kit/picker-dialog-contract`。
- 业务接入先例：`omnimux-influencer/src/client/components/Dialogs.jsx`（`ReferencePickerModal`）及 `omnimux/src/client/components/asset-picker/AssetPicker.jsx`。
- 资产库服务端接口：`omnimux-assets` 的 `GET /omnimux/assets/library` 与 `GET /omnimux/assets/library/preview`。
- 样式与文案合规：100% 消费宿主已定义 `--dsw-alias-*` / `--dsw-radius-*` / `--omnimux-motion-*` Token（裁剪遮罩使用 `var(--dsw-alias-bg-mask-1)`），零裸 Hex/rgba，零 `·` 中点分隔符，零「一键/检测到」，浮层无 `backdrop-filter`，状态改变直接呈现在控件/画布上不发冗余播报 Toast。

## 验证与验收计划
1. **前端高保真 HTML 演示**：先在 scratch 目录产出改前/改后、亮/暗主题、桌面/窄屏、完整交互态的独立 HTML 演示，并用真实浏览器检查通过后再写产品源码。
2. **单元与组件测试**：新增 `publish-media-cover.test.js` 与后端 `orchestrator.test.js` / `adapters.test.js` 回归用例，覆盖菜单项、资产库筛选/回退上传、默认首帧提取与过期取消、自定义封面、裁剪几何数学与弹窗、视频帧截取、草稿与提交流水线及 CDP 图片 `accept` 守卫。
3. **静态与全仓门禁**：`build:all`、`omnimux-social test`、`lint:i18n`、`guard-no-transparent-popover`、`verify-dsw-tokens`、`verify-plugin-boundaries`、`verify:stages`、`verify-anti-slop`、`test:agent-tools`、`verify:plugin-load`、`bundle-lock`、`workspace-check`。
4. **真实浏览器端到端验收**：以构建后的真实产物配合本地测试服务、真实 MP4 视频与图片资产库数据，在真实 Chromium 中验证首帧提取、Canvas 剪裁、帧截取、资产库弹窗、亮/暗主题及窄屏布局，并补齐 `social-stage.e2e.test.js` 端到端回归。

## 假设
- 通过 `dsh-ui-kit/picker-primitives`（`MediaPickerDialogBase`）消费 `/omnimux/assets/library` 接口可完整复用资产库选择器体验，且不会破坏插件边界门禁（`verify-plugin-boundaries`）。
- 浏览器离屏 `<video>` 与 `<canvas>` 提取首帧并上传 `media-store` 的流程可在同源视频 URL 上稳定生成封面图片，并通过 `AbortController` 与草稿代次（epoch）隔离避免竞态覆盖。
- 创作者平台适配器在 `uploadStagedCover` 中强制校验 `<input type="file">` 仅接收图片（`isDedicatedImageFileInput`），可避免误覆盖视频或图文主素材输入框。

## 证伪方式
- 在 `publish-media-cover.test.js` 与 `orchestrator.test.js`、`adapters.test.js` 中构造非法图片格式、过期首帧提取回调、仅接收视频或混合格式的 `<input type="file">`，若未按预期拒绝、取消或跳过，即证伪假设。
- 启动构建后的 `omnimux-social` 客户端产物与真实 MP4/PNG 测试服务，在真实 Chromium 内验证首帧自动裁剪、Canvas 选区裁剪、时间轴抽帧、资产库筛选确认、亮/暗双主题及 390px 窄屏无横向溢出，并检查控制台零报错。
