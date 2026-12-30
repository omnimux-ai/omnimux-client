# 修复视频悬浮图标遮挡 X 右上角移除按钮

## 背景与目标

Fixes #1617

在 X/Twitter 状态页（例如回复编辑框上传视频后的预览卡片）及同类带右上角操作控件的视频画面上，视频原生右上角会出现圆形「移除」（`×`）按钮（常见结构为 `<button aria-label="移除">` 或 `<div role="button">` 内包 `<div><svg><path/></svg></div>`，尺寸约 `32×32px`，边距约 `8–12px`）。

OmniMux 视频悬浮胶囊锚定在右上角（默认 `right: 14px, top: 14px`），通过 `probeCornerControl()` 检测右上角控件并左移避让，但实际仍直接压在「移除」按钮上。本修复从检测、避让间距、悬停穿透保护与缓存键四处治本，使胶囊在折叠态与展开态（含 `2.5px` 外光环）都与右上角「移除」按钮及相邻双按钮簇保持清晰留白，同时不影响无右上角按钮的普通时间线视频默认 `14px` 锚点。

## 假设

1. **子节点命中盲区**：`isControlSizedElement(hit)` 仅调用 `hit.matches(CONTROL_SELECTOR)` 而未向上调用 `hit.closest(CONTROL_SELECTOR)`。真实浏览器 `elementsFromPoint` 命中 `<button aria-label="移除">` 内部的 `<svg>`、`<path>` 或包装 `<div>` 时，`probeCornerControl()` 会误判为无控件并返回 `UNMEASURED_CONTROL`。同时将 `[role="link"]` 纳入 `CONTROL_SELECTOR` 与 `a[href]` 对齐（受 `controlMaxSize: 80` 约束，不会误拦大卡片链接）。
2. **单点单元素探测覆盖不足**：`defaultHitTest()` 仅在单个坐标 `(rect.right - 24, rect.top + 24)` 上读取首个非覆盖层节点，容易被非控件装饰层遮挡、漏掉偏移在默认胶囊+光环落点范围内的按钮，也无法在右上角出现相邻双按钮簇（或带 `24–34px` 间距、轻微纵向偏移的第二个按钮）时连续左移避让。
3. **避让净距过小**：`VIDEO_ANCHOR_SPEC.minClearance` 当前为 `4px`，扣除胶囊 `2.5px` 外光环（`CAPSULE_SPEC.haloWidth`）后视觉间距仅剩 `1.5px`；提升到 `10px` 可在保持 `offsetXRange: [14, 96]` 与默认 `offsetX/offsetY: 14` 不变的前提下留出 `7.5px` 视觉呼吸空间。
4. **悬停回退绕过控件守卫**：`detector.ts` 的 `resolvePointerTarget()` 同样只调用 `isControlSizedElement(top)`，且 `MediaDetector.handlePointerMove` 将「点测返回 `null`」与「点测命中控件并主动拒绝」混为一谈并继续走 `this.fallbackTarget(point)`（该回退未做控件过滤）。需在 `handlePointerMove` 中仅于 `hit === null` 时回退，并在 `fallbackTarget` 保留 `findControlSizedElement(target)` 纵深守卫，防止鼠标指向「移除」按钮内部图标或发生指针捕获重定向时仍侧向命中 `<video>`。
5. **横向位移与顶角入屏缓存陈旧**：`VideoAnchorProbe` 的缓存键仅包含 `(width, height, at)` 而未包含 `rect.right` 与顶角可见状态 `topVisible`（`rect.top + probeInsetY >= 0`），导致视频横向位置变化或从视口上方滚入时仍复用旧的 `controlLeft` 或 `UNMEASURED_CONTROL`。

## 证伪方式

1. 若实测或自动化测试出现以下任一情形，即证伪上述假设：
   - 真实浏览器中命中 `<button aria-label="移除">` 的内部 `<div>`、`<svg>` 或 `<path>` 后，胶囊折叠态或展开态（含 `2.5px` 外光环）仍与「移除」按钮存在重叠或净距不足；
   - 存在装饰性非控件兄弟层遮挡或右上角出现相邻双按钮簇时，探测未能识别全部右上角控件并左移避让（在 `offsetXRange: [14, 96]` 上限内）；
   - 鼠标直接移到「移除」按钮或其内部 `<svg>`/`<path>` 上时，`MediaDetector` 仍发出视频候选或阻断「移除」按钮点击；
   - 普通无右上角控件的时间线视频不再锚定于默认 `right: 14px, top: 14px`；
   - 视频仅发生横向位置变化（`rect.right` 变更而宽高未变）时，`VideoAnchorProbe` 仍返回旧的 `controlLeft`。
2. 可执行验证命令：
   - `cd plugins/plugins/omnimux-browser/extension && node scripts/build.mjs && corepack pnpm typecheck && corepack pnpm test`
   - `cd plugins/plugins/omnimux-browser && corepack pnpm exec vitest run --config vitest.e2e.config.ts tests/e2e/x-video-remove-button-anchor.e2e.spec.ts tests/e2e/x-list-video-download.e2e.spec.ts`
   - `node --test plugins/plugins/omnimux-browser/tests/zero-middot.test.ts`

## 免调研声明

本次改动为 `omnimux-browser` 插件 `media-hover` 模块内的 `L1` 缺陷修复，直接沿用既有 `VIDEO_ANCHOR_SPEC`、`probeCornerControl`、`VideoAnchorProbe` 与 `MediaDetector` 契约，不新增依赖、插件或公共协议，仅修复右上角控件命中识别、多点栈式探测、净距与缓存键缺陷。

## 回归验证

### 角落控件嵌套子节点与多点避让探测

- 输入范围：X/Twitter 状态页回复编辑框视频预览中的右上角「移除」按钮（`<button>` 与 `<div role="button">` 包裹 `<div><svg><path/></svg></div>`）、叠加非控件装饰层的 `elementsFromPoint` 栈、紧贴角落与偏下位置按钮、相邻双按钮簇、卡片级大按钮、横向位移缓存场景及 `VIDEO_ANCHOR_SPEC.minClearance` 净距约束。
- 性质：嵌套子节点命中均归一为父级控件矩形；栈探测跳过覆盖层与非控件层且在 `media` 及其祖先处停止；多点探测与相邻左移可在 `offsetXRange: [14, 96]` 内避开单按钮与双按钮簇；净距大于 `CAPSULE_SPEC.haloWidth + 4`；`rect.right` 变更会使缓存失效而纯纵向滚动保持单次探测缓存。
- 属性用例：`plugins/plugins/omnimux-browser/extension/tests/media-video-anchor.spec.ts`
- 撤回后失败：临时仅撤回 `video-anchor.ts` 中 `findControlSizedElement` 的 `closest` 查找、多点栈式探测、`STEP_LEFT_PROBE_OFFSETS`、`MAX_STEP_LEFT_PROBES`、`rect.right` 与 `topVisible` 缓存键并将 `messages.ts` 的 `minClearance` 退回 `4` 后，运行 `corepack pnpm exec vitest run tests/media-video-anchor.spec.ts` 退出码 1（8 failed / 16 passed）：两项缓存失效断言 `expected 1 to be 2`、净距断言 `expected 4 to be greater than or equal to 6.5`、子节点命中 `expected null to be <button aria-label="移除">`、以及四项角落/双按钮簇/24px 间距断言返回 `{ controlLeft: +0, measured: false }`（预期 `656`、`676`、`616`、`600`）。
- 恢复后通过：内存恢复全部修复后执行同一命令 `corepack pnpm exec vitest run tests/media-video-anchor.spec.ts`，24/24 全部通过（退出码 0）。

### 指针悬停移除按钮内部图标穿透回退

- 输入范围：位于视频上方的右上角 `<button aria-label="移除">` 及其内部 `<div>`、`<svg>`、`<path>`，分别通过 `resolvePointerTarget` 与带真实 `event.target` 的 `MediaDetector` `pointermove` 事件触发，并与视频空白区域对照。
- 性质：指向控件或其内部子节点时 `resolvePointerTarget` 返回 `null` 且 `MediaDetector` 不通过 `fallbackTarget` 回退发出视频候选；指向视频空白区域仍正常识别为 `video`。
- 属性用例：`plugins/plugins/omnimux-browser/extension/tests/media-video-detect.spec.ts`
- 撤回后失败：临时仅撤回 `detector.ts` 中 `resolvePointerTarget` 的 `findControlSizedElement` 调用、`handlePointerMove` 仅在 `hit === null` 时回退的门控以及 `fallbackTarget` 的控件守卫后，运行 `corepack pnpm exec vitest run tests/media-video-detect.spec.ts` 退出码 1（2 failed / 15 passed）：`returns null and blocks fallbackTarget when hovering nested icon inside a remove button` 报 `AssertionError: expected <video …(1)></video> to be null`，且 `does not fall back to wrapper event.target when elementFromPoint deliberately rejects a control` 报 `AssertionError: expected [ 'video' ] to deeply equal []`。
- 恢复后通过：内存恢复全部修复后执行同一命令 `corepack pnpm exec vitest run tests/media-video-detect.spec.ts`，17/17 全部通过（退出码 0）。
