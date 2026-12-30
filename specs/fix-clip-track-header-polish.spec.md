# Fix: Clip Track Header Polish (Issue #1549)

## 范围与根因

基于 PR #1526 独立评审与隔离 Electron 桌面端实测，修复 4 项小问题：

1. **角色覆写的标准轨道误显 `V` 源目标按钮**：`Timeline.tsx` 的加轨菜单以 `type: "video"` 创建 `role: "dialogue" | "music" | "captions"` 标准轨道。`TrackHeader.tsx` 原先仅按 `track.type` 计算 `targetKind`，导致桌面专业模式下 `Dialogue` 与 `Captions` 行误显 `V` 源目标按钮，与 `displayKind` 及 `track-targeting.ts` / `SourcePatch.tsx` 的类型守卫矛盾。
2. **默认轨道名未覆盖角色名与中文默认名**：`TrackHeader.tsx` 原先仅过滤 `Video|Audio|Text|Image|Graphics|Track`，导致字幕轨等删除确认弹窗出现英文默认名（如 `Captions`）而非语义短名（如 `字幕`）。
3. **轨道目标中文文案机翻生硬**：`i18n/zh/v1Editing.js` 内 8 个轨道目标词条仍含「轨迹目标」「瞄准」「未目标」「非目标轨道」等表述，且出现在桌面端徽章无障碍标签与右键菜单（`轨迹目标 (Shift+T)`）。
4. **触控粗指针介质缺少真实浏览器验证**：`track-header.css` 的 `@media (hover: none) and (pointer: coarse)` 保留 `22×22px` 紧凑按钮并用 `::after` 扩展热区（`inset: -6px -1px`），此前仅做静态检查，补齐真实 Chromium 测量回归。

## 调研与豁免

- 显式豁免：本次为 PR #1526 合并后的局部缺陷与文案收尾修复，不新增公共协议、不引入新依赖、不调整宿主壳或跨插件架构，无需新增开源对标调研。

## 假设

1. `track-targeting.ts` 的 `canTargetTrack`、`SourcePatch.tsx` 与 `pro-edit-tools.ts` 仍按底层 `track.type`（`audio` / `video` / `image`）处理源目标与轨道目标路由，未检查 `role` 或 `displayKind`。因此 `TrackHeader.tsx` 将「轨道目标」（`rawTargetKind`，驱动左侧徽章按钮与右键菜单 `设为目标轨道 (Shift+T)`）与「专业模式源目标 `V`/`A` 按钮」（`patchKind = resolveTrackSourcePatchKind(track.type, displayKind)`，且当 `isTarget` 为真时仍保留显示以便查看和清除）解耦：这样既消除角色覆写轨上矛盾的未激活 `V` 按钮，又绝不隐藏已激活的 `targetTracks` 或 `targetedTrackIds` 状态。
2. `getTrackKindShortKey('text', 'captions')` 返回 `'Captions'` 且在 `zh/v1Workspace.js` 已有对应中文词条「字幕」；当省略 `role` 时保持返回 `'Text'` 不变。
3. 在真实 Chromium 中将提取后的内置样式表 `@media (hover: none) and (pointer: coarse)` 重写为 `@media all` 并保留原始加载顺序与选择器权重，可确定性验证 `track-header.css` 确实压过 `editor-responsive.css` 的 `44px` 规则且 `::after` 热区生效。

## 证伪方式

1. `track-header-controls.test.js` 对 `resolveTrackSourcePatchKind`、`isDefaultTrackName`、`getTrackKindShortKey`、`TrackHeader.tsx` 接线与 8 条中文词条做静态与函数断言，并在修复前版本上执行真实回退-失败-恢复-通过验证。
2. `track-header-controls.e2e.test.js` 新增粗指针介质真实 Chromium 用例，验证 `compact-dark-390` 与 `compact-light-760` 下按钮维持 `22×22px`（`minWidth`/`minHeight: 0px`）、徽章 `20×20px` 且 `::after` 覆盖 `inset: -6px -1px`。
3. 隔离 Electron 桌面端复验专业模式下 `Dialogue` / `Captions` 行无 `V` 按钮、右键菜单显示 `设为目标轨道 (Shift+T)`、徽章无障碍标签为自然中文、窄屏 `820×780` 开关始终可见可点击。

## 回归验证

### 源目标对齐与轨道目标中文文案及默认名归一

- 输入范围：全部轨道底层类型（`video`/`audio`/`text`/`image`/`graphics`）与角色（`captions`/`dialogue`/`music`/`effects`/`ambience`）组合、32 个中英文默认轨道名与 5 个自定义轨道名、8 条轨道目标中文词条，以及粗指针触控介质下的 `compact-dark-390` 与 `compact-light-760` 场景。
- 性质：`resolveTrackSourcePatchKind` 仅对原生 `audio` 或显示为 `video`/`image` 的视觉轨返回源目标类型；`isDefaultTrackName` 过滤中英文与角色默认名并保留自定义名；8 条轨道目标中文词条保留 `{0}` 且不含机翻词与中点分隔符；粗指针下紧凑按钮维持 `22×22px` 并具备 `::after` 扩展热区。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/track-header-controls.test.js`
- 撤回后失败：保留新增工具导出并仅撤回 `TrackHeader.tsx` 与 `zh/v1Editing.js` 至基线 `9eecaaea1`，运行 `node --test plugins/plugins/omnimux-clip/src/client/track-header-controls.test.js` 失败（`pass 5 / fail 2`），业务断言分别报缺少 `rawTargetKind` / `patchKind` / `showSourcePatchButton` 解耦接线与词条 `Target or untarget the selected track (V1/A1 style)` 含 `未目标`。
- 恢复后通过：恢复 `TrackHeader.tsx` 与 `zh/v1Editing.js` 后运行同一命令全部通过（`pass 7 / fail 0`，退出码 0）。
- 关联浏览器用例：`plugins/plugins/omnimux-clip/src/client/track-header-controls.e2e.test.js`（新增粗指针触控介质真实 Chromium 用例，覆盖 `.clip-track-action-btn` 与 `button.workspace-track-badge` 的 `22×22px`/`20×20px` 尺寸及 `::after` 扩展热区）。
- 兄弟路径排查：确认 `TrackHeader.tsx` 为唯一消费 `resolveTrackSourcePatchKind` 与 `isDefaultTrackName` 的组件；`track-targeting.ts`、`SourcePatch.tsx` 与 `pro-edit-tools.ts` 仍按底层 `track.type` 处理路由（`TrackHeader.tsx` 保持 `rawTargetKind` 以避免隐藏 `Shift+T` 轨道目标或孤立已激活状态）；`MotionTrackingOverlay.tsx` 共用的 `"Track target"` 词条保持未改；`zh/*.js` 全量由 `clip-i18n.test.js` 校验无重复键。
