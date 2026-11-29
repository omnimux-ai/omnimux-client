# Spec: Hide Track Name and Add Mute / Delete Controls on Timeline Track Header (#483)

## 问题与目标

用户反馈（见 Issue #483）：时间轴轨道左侧 `169px` 栏内显示轨道名称（如 `Track 1`、`Track 2` 或拆轨后的音轨文件名）不仅冗余拥挤，且视频轨无法在轨道头直接静音，删除轨道也必须通过右键菜单两步触发。

本改动在保持上游 OpenReel 同步接缝最小化、且独立工坊与工作流画布剪辑器完全同源的前提下：
1. 轨道左侧栏不再显示轨道名称文本（保留右键重命名输入框与专业模式音频总线输出徽标）。
2. 为视频轨与音频轨统一提供图标化静音按钮（`Volume2` / `VolumeX`），与 `Eye` / `EyeOff` 视觉语义统一，并在播放期间将静音状态实时同步到 `RealtimeAudioGraph`。
3. 为每条轨道提供一键删除按钮（`Trash2`）：锁定轨道禁用；空轨道单击直接删除（支持 `⌘Z` 撤销）；含片段轨道弹出非阻塞锚定确认气泡后再删除。

## 对标研究与取舍

- 对标参考：开源网页非线性剪辑器常见设计中，简化模式下轨道左侧固定保留类型编号与核心开关图标（显隐、静音、删除），把轨道重命名收口至右键菜单，从而释放横向空间并减少误读。
- 取舍与边界：
  - 不改 `Timeline.tsx` 固定 `headerWidth = 169`，通过外部样式表 `src/client/theme/track-header.css` 分层控制简易与专业两套按钮尺寸，确保简易模式触控友好、专业模式全部 6 至 7 个控制按钮仍无溢出地容纳在 `169px` 内。
  - 删除安全策略按是否含片段分流：空轨道零弹窗直接删除（可撤销）；非空轨道使用不遮挡工作流的 Radix `Popover`（不透明语义背景，遵守 `guard:popover` 规则）防止误删片段。

## 假设

当 `TrackHeader.tsx` 移除常驻 `.workspace-track-name` 文本展示、对所有含音频能力轨道（`video`、`audio` 及含音频素材轨道）暴露受 `track.muted` 驱动的静音按钮、`Preview.tsx` 在 `timelineTracks` 变更时同步 `audioGraphRef.current.syncTrackStates(...)`，且所有轨道暴露带锁定禁用与非空二次确认的删除按钮并配合 `theme/track-header.css` 语义样式后：简易与专业双模式、独立与画布双入口的轨道左侧栏均能做到无轨道名展示、双轨直按静音实时生效、单点/确认删除行为可预期，且在深浅双主题下无颜色硬编码、无透明浮层、无横向溢出。

## 证伪方式

1. 暂存（`git stash push`）本 PR 对 `TrackHeader.tsx`、`Preview.tsx`、`track-header.css`、`OpenReelStudioTab.jsx`、`ClipStage.jsx`、`i18n/zh/timeline.js` 与 `i18n/zh/v1Editing.js` 的生产改动。
2. 运行 `node --test plugins/plugins/omnimux-clip/src/client/track-header-controls.test.js`：预期围绕隐藏常驻轨道名、视频轨静音按钮、`Preview.tsx` 实时音图同步、`Trash2` 删除按钮及确认气泡、`track-header.css` 语义注入顺序与中文文案的断言直接失败。
3. 恢复改动（`git stash pop`）并执行构建，复跑单测与 E2E 用例确认全部转绿。

## 验收标准

1. **隐藏轨道名**：简易/专业双模式下轨道左侧仅展示编号胶囊与控制按钮，不渲染常驻轨道名称文案；右键 `重命名轨道` 时仍可打开内联输入框；行 `aria-label` 与可访问名称完整保留。
2. **全轨道静音控制**：`V1`/`V2` 视频轨与 `A1`/`A2` 音频轨左侧均展示静音图标按钮（默认 `Volume2`，静音激活 `VolumeX` 高亮），点击切换 `track.muted` 并即时同步到正在播放的 `RealtimeAudioGraph`；右键与紧凑模式下拉菜单同步生效。
3. **显隐图标一致性**：视觉轨道显隐控件由字符圆点升级为 `Eye` / `EyeOff` 图标。
4. **安全删除按钮**：每条轨道右侧展示删除按钮（`Trash2`）；锁定轨道禁用；空轨道单击直接移除并支持撤销；含片段轨道点击弹出不透明确认气泡（展示片段数与 `⌘Z` 提示），点取消不删、点删除移除整轨及所属片段。
5. **双主题与门禁**：`theme/track-header.css` 严控 `.openreel-studio-root` 作用域与纯语义 Token，消除深色字面量对浅色主题的影响；所有单测、E2E、工作区门禁与真实浏览器亮暗/双模式验收通过。
