# 规格：Wave 2 创意工作室与媒体插件界面精简及 SaaS 术语统一 (Issue #1005)

## 背景与目标

基于 Wave 2 跨插件只读审计，本波次聚焦创意工作台与视频媒体插件组（`omnimux-workflow`、`omnimux-clip`、`omnimux-viewer`、`omnimux-video`），保持 `--dsw-alias-*` 语义 Token 单一真源、保留全部桌面 Golden E2E 契约选择器并严守 `plugins/plugins/omnimux-clip/src/client/openreel/` 只读红线，重点解决：

1. **P0 功能/文案严重缺陷**：
   - `omnimux-workflow` 删除单个创作页弹窗确认按钮误显示 `解散项目`（应为删除创作页）。
   - `omnimux-clip` 中 `zh/v1*.js` 存在机翻错译（约 232 处）与 `zh-CN.js` 59 组跨文件重复键覆盖（如 `Light` 主题选项被覆盖成 `灯光`），补充重复键回归测试守护。
   - `omnimux-workflow`（44 处运行态及 5 处加速方案兜底）与 `omnimux-clip`（92 处 EN 字典 key 通过展示层规范化）彻底清除界面可见中点分隔符（U+00B7）与 Emoji 图标，同时不破坏 `clip-i18n.test.js` 键名校验。
2. **P1 死控件、错误提示与冗余状态清理**：
   - 删除 `PromptTokenEditor` 无点击事件的 `提示词助手` 死按钮与装饰性 `T |` 分隔。
   - 调整 `ProjectAssetsView` 加入画布提示文案并下移视频时长，清理 `videoComposition` 硬编码假时长 `0:31`。
   - 清理 `omnimux-viewer` 无报错粘贴成功提示、视频卡片误写 `下载原图`、行业词 `当前模特原图`、`MediaViewerComposerData` 自造默认通道标签与 `卡槽`/`入槽`/`执行中枢` 工程黑话。
   - 清理 `CanvasRelinkDialog` 大量重复 `已在线` 绿色徽章与原始 `SHA-256` 哈希、压平 `ClipExportRecipeDialog` 四联卡片统计。
   - 隐藏选项数少于 2 的单选项选择器（`VoicePickerDialog`、`AppTab`、`MediaConfigControls`；保留画布参数弹窗既有 `CfgSegment` 单选项只读能力展示契约）。
3. **P2 视觉工艺与浅暗双主题打磨**：
   - 替换破坏浅色主题的裸 hex/rgba 颜色与暗色专属 Tailwind 类为 allowlist `--dsw-*` Token，提升小于 12px 的可读界面字号。

### 明确范围（In Scope）
- `plugins/plugins/omnimux-video/{src,dsh.manifest.json,locale}/**`
- `plugins/plugins/omnimux-viewer/{src,tests,locale}/**`
- `plugins/plugins/omnimux-clip/{src/client,tests,dsh.manifest.json,locale}/**`（严格排除 `src/client/openreel/**`）
- `plugins/plugins/omnimux-workflow/{src,tests,locale}/**`

### 明确例外（Waived / Out of Scope）
- `plugins/plugins/omnimux-clip/src/client/openreel/**` 为上游 MIT 镜像目录，零修改，英文模式中点分隔通过 `translate.js` 展示层统一规范化处理。
- `omnimux-video/src/understand/schemas.js` 中供下游正则解析依赖的 `**[0-3秒] 黄金钩子 (Hook)**` 行保持解析兼容。
- 桌面 Golden E2E 契约标签（`创建项目` / `Create Project`、Viewer `图像` / `视频` Tab）保持原名不变。

## 既有先例与设计对齐
- `plugins/packages/dsh-ui-kit` 与 `plugins/scripts/dsw-token-allowlist.json` 定义语义 Token 与组件原语真源。
- `plugins/scripts/scan-ui-gates.mjs` 与 `plugins/scripts/i18n-lint.mjs` 守护 UI01 至 UI12 及双语键对齐。

## 假设
- 通过 `translate.js` 展示层清理 `omnimux-clip` 英文文案中的中点分隔符并保留 `zh-CN.js` 原始英文 key，既可消除英文界面违禁符号，又不影响 `clip-i18n.test.js` 对上游 `t('...')` 字面量的校验。
- 将 `omnimux-workflow`、`omnimux-clip` 与 `omnimux-viewer` 的冗余副标题、非告警状态徽章与 `< 2` 单选项选择器收起或转为纯文本后，用户核心创建、关联、配置与导出操作依然完整可达，且浅/暗双主题均满足可读对比度。

## 证伪方式
- 运行 `build:all`、`workspace-check`、`test:ui`、`lint:i18n`、`verify:dsw-tokens`、`guard:popover`、`verify:stages`、`verify-test-standard-declarations`、`verify-fix-regression-test`、`auto-qa-gate --diff` 以及四个插件完整单元与端到端测试；任一测试失败、键冲突或静态门禁报错即证伪当前修改。

## 旧标准变更

- `plugins/plugins/omnimux-viewer/src/media-viewer/media-viewer-composer.test.js` :: `项 5: MediaViewerComposer.jsx setNotice 处理 room === Infinity 文案`
  移除工程黑话「卡槽」，改用「参考区已满，无法再添加素材」。
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-viewer-composer.test.js` :: `审秋毫最新 3 项闭环复核（1 High + 2 Medium）专项回归验证`
  移除工程黑话「入槽」，改为「添加素材失败，请重试」。
- `plugins/plugins/omnimux-viewer/src/media-viewer/slot-multiselect-contract.test.js` :: `Muse Image (max 10) 支持本地多文件一次入槽成叠卡并释放在白名单外或超限文件的 blob URL`
  提示文案移除「未入槽」，改为「未添加」。
- `plugins/plugins/omnimux-viewer/src/media-viewer/slot-multiselect-contract.test.js` :: `Seedance 2.5 视频全能参考支持视频多选、格式/大小限制与无封面视频预览；编辑模式保持单视频`
  移除参考缩略图封面角标 `.omx-ref-picker-media-badge`，验证封面保持干净无叠层贴纸。
- `plugins/plugins/omnimux-viewer/src/media-viewer/toolbar-buttons.test.js` :: `图像生成顶栏：打开与下载统一为图标按钮，分栏切换已移除`
  顶栏打开与下载提示改为按媒体类型切换（`在系统应用中打开`/`在默认应用中打开`、`下载原视频`/`下载原图`）。
- `plugins/plugins/omnimux-viewer/src/media-viewer/session-highlights-lineage.test.js` :: `gallery badge contrast in dark theme, broken-preview fallbacks, and lineage prompt box overflow guard`
  移除画廊封面叠层角标 `.omx-mv-gallery-card__badge`，改在信息行验证纯文本 `.omx-mv-gallery-card__duration` 样式。
- `plugins/plugins/omnimux-viewer/src/media-viewer/session-highlights-lineage.e2e.test.js` :: `E2E (Real Chromium): Highlights gallery, lineage drawer, View in chat, reuse prompt & sanitized share export`
  画廊验证改为确认视频封面无叠层角标，且时长文本位于 `.omx-mv-gallery-card__meta .omx-mv-gallery-card__duration`。
- `plugins/plugins/omnimux-viewer/src/media-viewer/session-highlights-lineage.e2e.test.js` :: `generated preview errors stay with the affected asset and long prompts fit their drawer (#635, #587)`
  属性测试改为断言视频封面无叠层角标，同时信息行时长具备正常前景文本色。
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-config-controls.e2e.test.js` :: `Step 3: 分段控制器（Track & Pill）对齐 design.md §2.2`
  移除破坏浅色主题的 `#1c1c1f` 暗色硬编码回退，保留纯净 `--dsw-alias-bg-layer-2` Token 校验。
- `plugins/plugins/omnimux-viewer/src/media-viewer/cascade-panel-opaque.e2e.test.js` :: `契约验证: 图像生成浮层面板取消透明效果并具备不透明实体底色 (AC-1 & AC-2)`
  移除 `.omx-popover-shell`、`.omx-cascade-panel`、`.omx-op-mode-popover` 与 `.omx-params-panel` 对暗色硬编码 `#1c1c1f` 回退的断言，改测纯净 `var(--dsw-alias-bg-layer-2)` Token 与无 `backdrop-filter` 契约。
- `plugins/plugins/omnimux-viewer/src/media-viewer/cascade-panel-opaque.e2e.test.js` :: `契约验证: 底部胶囊条触发按钮与激活态选项卡具备实体兜底底色 (AC-2)`
  移除 `.omx-capsule-trigger:hover`、`.omx-capsule-trigger.is-active` 与 `.omx-mode-pill.is-active` 的 `#1c1c1f` 硬编码回退断言，改测 `--dsw-alias-bg-layer-2` 语义 Token。
- `plugins/plugins/omnimux-viewer/src/media-viewer/cascade-panel-opaque.e2e.test.js` :: `防御性安全门禁: 浮层规则均保留 --dsw-alias-bg-layer-2 + #1c1c1f 兜底，且全文件无未定义 --dsw-alias-bg-elevated`
  同步更新门禁断言，确保浮层选择器均消费 `var(--dsw-alias-bg-layer-2)` 且显式禁止残留 `#1c1c1f` 与 `--dsw-alias-bg-elevated`。
- `plugins/plugins/omnimux-viewer/src/media-viewer/gpt-image-gateway-3071.e2e.test.js` :: `image channel switch retains ratio and narrows standard resolution/batch without widening`
  切换至仅有单一 `1K` 清晰度选项的「标准版」后，改为断言隐藏冗余清晰度选择器（`.omx-subcol-clarity === null`），同时仍校验内部参数收窄至 `1K` 且切回「经济版」后恢复全部清晰度选项。
- `plugins/plugins/omnimux-video/src/understand/understand.test.js` :: `keeps data.hook readable by the legacy breakdown parser`
  视频拆解提示词中的 Hook 标题由 `## ⚡ 黄金 3 秒 HOOK` 优化为纯净中文化 SaaS 术语 `## 黄金 3 秒钩子`（去除 Emoji 与英文缩写），保留底层 `[0-3秒] 黄金钩子 (Hook)` 解析契约，同步更新断言文本。
- `plugins/plugins/omnimux-clip/src/client/clip-i18n.test.js` :: `zh dictionary entries all translate under zh and fall back under en`
  在保持只读 `openreel/` 源码与字典 key 不变的前提下，`makeClipT('en')` 经 `sanitizeEnDisplay` 清除英文界面中点/实心圆点分隔符，同步校验英文渲染输出无违禁中点符号并补充跨模块重复键及机翻残留守护用例。
- `plugins/plugins/omnimux-workflow/tests/e2e/tabs-toolbar-polish.e2e.test.mjs` :: `E2E: 项目详情页选项卡图标与新建按键对齐 design.md 规范契约`
  移除选项卡冗余 `<Info size={13} className="omnimux-tab-info-icon" />` 与提示气泡，改为断言页面中不再渲染 `omnimux-tab-info-icon` 与字符 `ⓘ`，保留新建按钮 32px/8px 几何契约。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/panelVisualRestoration.test.mjs` :: `TC-737-02: PromptTokenEditor 字数与元数据统计栏对齐图 2`
  移除 `PromptTokenEditor` 中无点击回调的 `提示词助手` 死 `<Copy>` 按钮与装饰性 `T |`，保留 `wf-prompt-token-meta-bar` 与 `wf-prompt-token-meta-count` 字数统计契约。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/audioParams/voicePickerDialog.test.mjs` :: `VoicePickerDialog：结构契约（标题 / 搜索 / 四维筛选 / 空态 / 底部选中条）`
  移除音色搜索输入框占位文本末尾多余 ASCII 省略号 `...`，改为校验 `placeholder="搜索音色"`。
