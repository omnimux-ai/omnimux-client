# 一级标签栏长按拖拽排序与顺序持久化（#1746）

## 背景与范围

灵感社区、资产库、项目库、社媒运营与 TikTok 选品的一级标签栏目前顺序固定，用户无法按常用顺序重排入口。本任务在共享组件 `dsh-ui-kit` 的 `Tabs` 中新增默认关闭的 `reorderable` 能力与独立零依赖子路径 `dsh-ui-kit/tab-order`，并接入上述 5 个主页面一级标签栏；弹窗、抽屉与二级小标签保持固定。

接入清单与持久化键：

| 插件 | 存储键 | 默认顺序 | 默认回退 |
| --- | --- | --- | --- |
| `omnimux-inspiration` | `omnimux-inspiration:tab-order` | `public`, `local`, `rivals` | `public` |
| `omnimux-assets` | `omnimux-assets:tab-order` | `local`, `cloud`, `product`, `generations` | `local`（外部深链 `filterType: 'product'` 优先） |
| `omnimux-workflow` | `omnimux-workflow:library-tab-order` | `local`, `apps` | `local` |
| `omnimux-social` | `omnimux-social:tab-order` | `publish`, `analytics`, `accounts`, `automation` | `publish` |
| `omnimux-tiktok-selection` | `omnimux-tiktok-selection:tab-order` | `discovery`, `gate`, `library`, `assets`, `automation`, `risk` | `discovery` |

## 交互与验收口径

- 触发方式：仅主按键、非禁用项且 `reorderable && items.length > 1` 时生效。长按 `dragHoldMs`（默认 `250ms`）且位移不超过 `6px` 后进入拖拽态；短按正常切换标签；长按等待期间漂移超过 `6px` 立即取消以保护滑动与滚动。
- 拖拽视觉：`underline` 变体浮起胶囊使用 `--dsw-alias-bg-module-platform` 配 `--dsw-elevation-stroke` 与 `--dsw-elevation-soft`，通过 `inset-block: 6px`（`.sm` 为 `4px`）且零纵向抬升保持在 `44px/48px` 工具栏内不裁切；`pill` 变体使用 `--dsw-alias-bg-layer-3` 配同款阴影与圆角。拖拽期间采用合成层 `translate3d` 驱动被拖项与邻项平滑让位，指示线（`--ind-x`/`--ind-w`）同步跟随激活项。
- 结束与取消：松手落位后抑制紧随的尾部 `click`（松手后 `60ms` 兜底复位并在 `onClick` 或下次 `pointerdown` 立即清除），下一次正常点击恢复切换；落位时执行 `180ms` 平滑归位（`prefers-reduced-motion: reduce` 下跳过）。`Escape`、`pointercancel`、`blur` 或 `visibilitychange` 立即取消并恢复拖前顺序，不写存储也不触发 `onReorder`；其中 `Escape` 取消会阻断事件继续冒泡到按钮 `onKeyDown`，并保持点击抑制直到对应的 `pointerup`/`pointercancel` 触发后再走上述复位窗口。
- 键盘操作：焦点在可排序标签上按 `Alt + ArrowLeft` / `Alt + ArrowRight` 即可前后换位，并同步持久化与焦点保持；常规方向键、`Home`/`End` 导航行为不变。
- 持久化与重开默认：拖拽或键盘调序后写入 `localStorage`（并广播 `omnimux:tab-order-change` 事件保持同页多处同步）；下次打开主页面默认选中当前保存顺序的首个有效标签。存储损坏、只含已失效 ID 或读取抛错时安全回退默认顺序并打印 debug 日志，不静默吞错。
- 9 态与跨环境验收：覆盖 Default、Hover、Focus-Visible、Active/Pending、Dragging、Disabled、Light/Dark 双主题及 `390px` 窄屏无横向/纵向裁切，并验证非排序标签栏不受长按影响。

## 假设

如果共享 `Tabs` 组件通过零依赖纯函数子路径 `dsh-ui-kit/tab-order` 封装顺序归一化、本地存储读写与不等宽水平拖拽换位几何算法，并在 `Tabs` 内以长按 `250ms` 与 `6px` 漂移容差驱动合成层 `translate3d` 拖拽态与指示线同步，那么 5 个主页面一级标签栏可以在不引入第三方依赖、不破坏现有 `dsh-ui-kit` 测试桩、且不突破 `44px/48px` 工具栏裁切边界的前提下，实现流畅且可持久化的拖拽重排与重开默认落首位行为。

## 证伪方式

在真实 Chromium（`ego-browser` 与无头 E2E）及单测中检查以下可观测现象：若出现短按切换被长按误拦截、拖后尾部 `click` 误切换标签、长按等待期间超过 `6px` 仍误触发拖拽、不等宽标签在临界像素反复震荡换位、`48px` 单行工具栏内浮起胶囊上下裁切、亮色模式下浮起胶囊与白色底板融底、`Escape` 取消后顺序被误改写、刷新页面未默认选中保存的首位标签、或 `AssetsStage` 的 `filterType: 'product'` 深链被本地顺序覆盖，即说明假设不成立，须定位并修复后重验。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：在零新增运行时依赖前提下，为共享组件 `dsh-ui-kit` 的 `Tabs` 增加可选长按拖拽排序与跨会话顺序记忆能力，同步接入 5 个主页面一级标签栏；不得破坏既有 `Tabs` 键盘导航、现有 `dsh-ui-kit` 测试桩、`DESIGN.md` Token 白名单及 `44px/48px` 工具栏裁切边界。

### 对标 1：`clauderic/dnd-kit`

- 来源：`clauderic/dnd-kit`
- 固定版本：`@dnd-kit/core@6.3.1`（`e9215e820798459ae036896fce7fd9a6fe855772`）
- 证据引用：`https://github.com/clauderic/dnd-kit/blob/e9215e820798459ae036896fce7fd9a6fe855772/packages/core/src/sensors/pointer/AbstractPointerSensor.ts` 与 `https://github.com/clauderic/dnd-kit/blob/e9215e820798459ae036896fce7fd9a6fe855772/packages/sortable/src/strategies/horizontalListSorting.ts`
- 证据等级：`source-read`
- 许可证核验：MIT；仅借鉴长按延时加漂移容差激活约束与不等宽水平位移计算思路，未复制代码或资产。
- 借鉴点：`DelayConstraint`（`delay` + `tolerance` 区分长按拖拽与点击或横向滚动）、`Escape`/`blur`/`visibilitychange` 取消与 `dragstart`/`contextmenu` 屏蔽，以及基于实测矩形宽度和间距（`width + gap`）的纯合成层 `translate3d` 水平移位策略。
- 不采用及原因：不引入 `@dnd-kit/core` 与 `@dnd-kit/sortable` 运行时依赖；`dsh-ui-kit` 保持零第三方运行时依赖，且本仓需直接同步 `Tabs` 下划线/胶囊指示器（`--ind-x`/`--ind-w`）及 `48px` 单行工具栏裁切边界。
- 反面样本或已知限制：`AbstractPointerSensor.ts` 通过固定 `50ms` 延迟移除文档事件监听来吞掉尾部 `click`，在短按取消或高速连点时存在误吞风险；本实现改为仅在实际激活拖拽后标记一次点击抑制并在点击回调或下一帧复位。

### 对标 2：`motiondivision/motion`

- 来源：`motiondivision/motion`
- 固定版本：`v12.23.24`（`b5df740a4649ee64a07523fc9f362c56f240eb3f`）
- 证据引用：`https://github.com/motiondivision/motion/blob/b5df740a4649ee64a07523fc9f362c56f240eb3f/packages/framer-motion/src/components/Reorder/utils/check-reorder.ts` 与 `https://github.com/motiondivision/motion/blob/b5df740a4649ee64a07523fc9f362c56f240eb3f/packages/framer-motion/src/components/Reorder/Group.tsx`
- 证据等级：`source-read`
- 许可证核验：MIT；仅借鉴邻项中点越界换位与轴向锁定思路，未复制代码或资产。
- 借鉴点：使用拖拽边缘相对邻项视觉中点越界（`max + offset > nextCenter` / `min + offset < prevCenter`）触发换位，避免不等宽标签在临界像素反复抖动。
- 不采用及原因：不引入 `framer-motion` 布局投影运行时，也不依赖指针瞬时速度 `velocity` 门控（慢速微调跨越中点时会失效）；改用基于快照矩形计算的纯几何迟滞死区（右移与左移阈值间至少相隔 `gap` 像素）加 CSS `transform` 过渡。
- 反面样本或已知限制：`check-reorder.ts` 在 `velocity === 0` 时直接返回原顺序，慢速精调或单步跨越多个短标签时容易迟滞；本实现使用单向 `while` 循环与无速度依赖的中点越界判断解决。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅在 `omnimux-inspiration` 用原生 HTML5 drag API 实现） | 改动面小，无需修改 `dsh-ui-kit` 公开导出 | 无法复用给其余 4 个主页面；HTML5 drag 难以同步 `Tabs` 指示线且在 macOS Electron 拖影样式粗糙，易与窗口拖拽区冲突 | 在 5 个主页面分别复制实现会导致交互手感与存储契约漂移，且触控/长按容差体验差 | 放弃 |
| 方案 B（推荐方案：在 `dsh-ui-kit` 内建零依赖 `tab-order` 子路径与 `Tabs` 长按 `250ms` Pointer 拖拽，接入 5 个主页面） | 单一真源，零新增依赖，完全复用 `DESIGN.md` Token 与指示线同步逻辑，不影响二级标签与既有测试桩 | 需要维护共享组件导出与覆盖拖拽几何、取消、持久化及深链优先的回归测试 | 若未来某页面支持动态增删异步标签项，需确认 `normalizeTabOrder` 能稳定保留新标签在尾部且不丢项 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若真实浏览器实测中 Pointer 事件与 `48px` 单行工具栏、`overflow-x: auto` 滚动或桌面窗口 `-webkit-app-region: drag` 发生不可修复的裁切或吞事件冲突，或者任一主页面存在与 `resolveInitialTabId` 冲突的外部深链覆盖逻辑，则停止当前方案并重新评估工具栏容器契约或改为受控回退方案。
- 最小实验：先编写覆盖亮/暗主题与 `390px` 窄屏、模拟重新打开落首位的独立可交互 HTML 演示并在 `ego-browser` 实测拖拽与裁切边界；随后在 `dsh-ui-kit` 中编译并通过 `tab-order.test.js`、`Tabs.reorder.e2e.test.js` 与 5 个插件定向回归。
- 原创与许可证声明：本实现全部为原创代码，未复制 `dnd-kit` 或 `motion` 源代码、文案或视觉资产。

## 回归验证

### 按 Escape 取消拖拽后延迟松手误切换非激活标签

- 输入范围：在真实 Chromium 中长按非激活标签（`rivals`）250ms 进入拖拽态并移动 `12px`，按 `Escape` 取消拖拽后等待 `140ms`（大于 `60ms` 兜底窗口），随后在原标签按钮中心松开鼠标。
- 性质：取消拖拽后无论间隔多久松开原按压按钮，都不应改写 `order`、本地存储或触发误切 `activeId`（保持 `'local'`）。
- 属性用例：`plugins/packages/dsh-ui-kit/src/tabs/Tabs.reorder.e2e.test.js`
- 撤回后失败：在内存中将 `Tabs.tsx` 撤回为 `cancelGesture()` 固定 `60ms` 定时器并移除 `Escape` 的 `stopPropagation()` 与 `handleTabKeyDown` 早退后重建并运行 `node --test plugins/packages/dsh-ui-kit/src/tabs/Tabs.reorder.e2e.test.js`，退出码 `1`，断言失败：`delayed release on original inactive tab after Escape must not switch active tab ('rivals' !== 'local')`。
- 恢复后通过：恢复 `Tabs.tsx` 并重建后重跑 `node --test plugins/packages/dsh-ui-kit/src/tabs/Tabs.reorder.e2e.test.js`，全部断言通过（退出码 `0`）。

## 旧标准变更

- `plugins/plugins/omnimux-inspiration/src/client/inspiration-community-tabs.e2e.test.js` :: `灵感社区打开时默认停在爆款趋势，栏目只有三项`
  - 原断言：匹配 `useState('public')`。
  - 变更理由：按工单 #1746 产品决策，灵感社区一级标签栏开启 `reorderable` 并使用 `resolveInitialTabId(INSPIRATION_TAB_ORDER_STORAGE_KEY, INSPIRATION_TABS, 'public')` 在未定制时仍默认停在 `'public'`、定制排序后重开默认进入首位标签。
  - 新期望证据：更新后的正则直接校验 `resolveInitialTabId(..., 'public')` 回退以及 `reorderable` / `orderStorageKey` 接线，并已随 `inspiration-community-tabs.e2e.test.js` 与 `use-inspiration-feed.test.js` 全绿通过。

- `plugins/plugins/omnimux-workflow/src/client/projects/local-tab-placeholder.test.mjs` :: `ProjectLibraryPage mounts a pressed 本地项目 FilterBar tab`
  - 原断言：匹配 `useState('local')` 与不带 `reorderable` 的 `<Tabs ... variant="underline"`。
  - 变更理由：按工单 #1746 产品决策，项目库一级标签栏开启 `reorderable` 并使用 `resolveInitialTabId(WORKFLOW_LIBRARY_TAB_ORDER_STORAGE_KEY, WORKFLOW_LIBRARY_TAB_IDS, 'local')` 在未定制时仍默认进入 `'local'`、定制排序后重开默认进入首位标签。
  - 新期望证据：更新后的正则直接校验 `resolveInitialTabId(..., 'local')` 回退以及 `reorderable` / `orderStorageKey` 接线，并已随 `local-tab-placeholder.test.mjs` 与 `Tabs.reorder.e2e.test.js` 全绿通过。
