# Apple HIG 级联模型菜单交互与安全三角防错位

- 关联任务：用户反馈画布节点「品牌 / 型号 / 渠道」级联菜单在鼠标跨列切换时容易错位，要求按 Apple HIG 交互与 UI 规范改进（同步治理兄弟路径 `omnimux-viewer` 三列模型菜单）。
- 作用域：`omnimux-workflow`（`ModelCascadeMenu.tsx`、`cascadeMenuAim.ts`、`components.css`）与 `omnimux-viewer`（`MediaConfigControls.jsx`、`cascadeMenuAim.js`、`styles.js`）。

## 假设

1. **交互错位根因**：当前级联菜单在品牌项和型号项上以 0ms 响应 `onMouseEnter`，且缺少面向目标子列的几何安全三角（Aiming Cone）保护，用户在鼠标斜向移向右侧子列途中扫过相邻行会立刻切换子列内容；同时 `.wf-loomi-popover` 用 `gap: 8px` 把三列拆成独立边框卡片，跨列存在 8px 透明死区，且 `onMouseLeave` 离开整个浮层边缘 1px 就立即清空预览态并弹回已提交品牌。
2. **视觉与无障碍缺陷**：当前同时对「已提交品牌（`Google`）」叠加双层强描边与高亮底色，并使用硬编码荧光绿 `rgb(0, 230, 118)` 勾选图标（浅色白底对比度仅 `1.67:1`，低于 WCAG 3:1），与正在浏览的品牌（如 `Muse`）产生双高亮竞争；型号项默认带实线框、品牌/型号行缺少子菜单展开箭头 `ChevronRight`、内外圆角不同心，且缺乏方向键跨列键盘导航。
3. **改进假设**：将多列收敛为 Apple Miller-Column 风格的单一体化 L2 高可读不透明浮层（`gap: 0` + 1px 发丝竖线分隔 + `16px` 外圆角与 `10px` 内圆角同心），配合零依赖纯函数几何安全三角（右向移动意图标定 + 220ms 停留提交 + 子列进入立即锁定）并取消 `onMouseLeave` 预览回弹，以及单一激活分支高亮 + 柔和语义勾选 + 完整方向键导航，可在保持纵向浏览 0ms 响应的前提下消除斜向跨列错位并满足双主题对比度与防透底门禁。

## 证伪方式

出现以下任一可观测结果即证伪上述假设：

1. 斜向拖动指针从起始品牌/型号行指向右侧子列顶部、中部或底部时，途中经过的相邻行触发子列提前切换（错位）。
2. 沿同一列纯粹纵向移动鼠标（`current.x <= anchor.x`）时出现明显切换延迟或无法立即切换。
3. 鼠标在浮层边缘外略微越界（未关闭浮层）时，右侧子列仍弹回已提交品牌。
4. 浅色或深色主题下，勾选图标、激活文本或边框对比度低于 WCAG 阈值（UI/图标 `< 3:1`，常规文本 `< 4.5:1`），或浮层出现 `backdrop-filter` / 半透明穿透。
5. 悬停切换品牌/型号时浮层高度跳动，或既有菜单契约测试、浮层防透底门禁、Token 白名单门禁任一失败。

验证命令：

- `node --import ./test-setup.mjs --test src/canvas/editor/components/MaterialNode/ConfigPanel/cascadeMenuAim.test.mjs src/canvas/editor/components/MaterialNode/ConfigPanel/modelCascadeMenu.test.mjs src/canvas/editor/components/MaterialNode/ConfigPanel/modelCascadeInteractions.test.mjs`
- `node --test src/media-viewer/cascadeMenuAim.test.js src/media-viewer/cascade-panel-opaque.e2e.test.js`
- `node plugins/scripts/guard-no-transparent-popover.mjs`
- `node plugins/scripts/verify-dsw-tokens.mjs`
- 在隔离 `canvas-harness` 中通过 `ego-browser` 执行真实鼠标斜向扫掠、纵向切换、边缘越界、方向键导航、亮/暗双主题及 `390px` 窄屏实测截图核验。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：解决画布与媒体查看器三级模型级联菜单在跨列指针移动时的误切换与视觉双高亮冲突；保持目录数据源、节点原子写入、`POPOVER_MAX_WIDTH = 814` 与高度锁定范围（`160..400px`）不变，且满足 L2 浮层不透明硬门禁（零 `backdrop-filter`）。

### 对标 1：Apple Human Interface Guidelines — Menus & Popovers

- 来源：https://developer.apple.com/design/human-interface-guidelines/menus 与 https://developer.apple.com/design/human-interface-guidelines/popovers
- 固定版本：2026-06-08（Menus 页面更新日期）
- 证据引用：https://developer.apple.com/design/human-interface-guidelines/menus （Submenus / Toggled items 章节）与 https://developer.apple.com/design/human-interface-guidelines/popovers （Best practices 章节）
- 证据等级：official-doc
- 借鉴点：采用单一一体化 Popover 承接层级浏览而非多块分离悬浮卡片（消除 `gap: 8px` 死区）；在拥有子级的行尾统一展示展开箭头（`ChevronRight`）；用安静的勾选标记表达「已提交值」，用单一 tonal 填充表达「当前展开分支」，避免双高亮打架；补齐完整方向键跨列导航。
- 不采用及原因：不照搬 macOS 原生菜单的半透明 `backdrop-filter` 材质，因为本仓 `DESIGN.md §4.2` 与 `guard-no-transparent-popover.mjs` 强制 L2 交互浮层使用完全不透明背板（`alpha >= 1`），防止点阵画布内容透底干扰阅读。
- 反面样本或已知限制：Apple Popovers 指南建议避免多层嵌套弹出框，但在本工作流节点场景中三列 Miller-Column 需要同屏对比型号与线路报价，因此收敛为单个一体圆角容器内的发丝分隔分栏。

### 对标 2：Floating UI `safePolygon` 与宿主 `pointer-grace.ts`

- 来源：https://floating-ui.com/docs/useHover#safepolygon 与 `app/deepseek-harness/packages/client/ui-primitives/src/client/pointer-grace.ts`
- 固定版本：2026-12-25（Floating UI 官方文档核查日期）；`app/deepseek-harness` 子模块提交 `42235f1263a2e7bd2e07617d27f498dcbb77a261`
- 证据引用：https://floating-ui.com/docs/useHover#safepolygon （`requireIntent` 与 `buffer` 参数契约）；`app/deepseek-harness/packages/client/ui-primitives/src/client/pointer-grace.ts:8-47`
- 证据等级：official-doc
- 借鉴点：仅在指针明确向右朝向目标子列移动且落入带垂直缓冲（`12px`）的安全三角形内时才延后切换，并叠加 220ms 停顿提交定时器；纵向浏览保持 0ms 瞬时响应，进入子列即取消待决切换。
- 不采用及原因：不引入 `@floating-ui/react` 作为新运行时依赖，避免为约 120 行纯几何判定增加跨包依赖和打包体积，也避免触动 `L2-Heavy` 依赖变更门禁。
- 反面样本或已知限制：若仅使用固定时间宽限（如 `pointer-grace.ts` 的单一 200ms 延迟），纵向快速浏览会感到粘滞，而慢速斜向移动超过 200ms 仍会误触发；因此改用轨迹意图驱动的安全三角并配合移动重置停顿定时器。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅加固定 150ms hover 延迟） | 改动行数最少，无需几何计算 | 纵向浏览全部变慢 150ms；慢速斜移超过 150ms 依旧错位；视觉双高亮、8px 死区和硬编码低对比勾选未解决 | 用户缓慢斜移 300ms 跨越 4 个品牌时仍误切子列，且快速扫看不同品牌出现明显滞后感 | 放弃 |
| 方案 B（推荐方案：Apple Miller-Column 一体化单浮层 + 零依赖几何安全三角 + 视觉层级与键盘导航升级） | 斜移零误触、纵向 0ms 瞬时响应、消除 8px 死区与边缘回弹、单一清晰激活路径、双主题对比度达标且满足防透底门禁 | 需维护一个纯函数瞄准控制器及对应属性回归测试，并同步更新兄弟组件 `omnimux-viewer` | 极端窄屏（`< 400px`）下三列宽度被等比压缩，需依赖既有 `calc(100vw - 24px)` 与横竖滚动保护，后续可在独立移动端规范中演进分页抽屉 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若真实浏览器中斜向移动轨迹（从起始行到目标子列四角）仍发生中间行抢占，或纵向切换出现感知迟滞，或既有 `modelCascadeMenu.test.mjs` / `guard-no-transparent-popover.mjs` 无法兼容，则停下重审几何参数或回退备选设计。
- 最小实验：先在纯函数控制器上跑参数化几何属性测试并做「撤回安全三角判定 → 失败 → 恢复 → 通过」双向验证，再在隔离 `canvas-harness` 实测鼠标斜向扫掠与双主题截图。
- 原创与许可证声明：本任务代码、几何算法与界面样式均为原创实现，仅参考 Apple HIG 公开交互指引与 Floating UI 公开设计思想，未复制任何第三方源码或视觉资产。

## 回归验证

### 画布级联模型菜单斜向跨列误切换与视觉双高亮

- 输入范围：3 种列宽（`140`/`176`/`220px`）× 3 种列高（`160`/`280`/`400px`）× 9 组起止斜向轨迹（共 81 组参数化组合），以及纯纵向/左向移动、停顿超时（`220ms`）和真实挂载 `ModelCascadeMenu` DOM 的鼠标斜移、边缘越界与方向键跨列导航。
- 性质：向右朝目标子列移动且落在带 `12px` 垂直缓冲的几何安全三角内时，中间行悬停必须延后（进入子列即取消）；纯纵向或左向浏览 0ms 立即提交；离开边缘不重置预览；非当前分支的已提交品牌不与展开分支抢高亮且无硬编码荧光绿勾选。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/cascadeMenuAim.test.mjs`
- 撤回后失败：仅撤回 `cascadeMenuAim.ts` 中 `isMovingTowardSubmenu` 核心判定（直接返回 `false`）后运行 `node --import ./test-setup.mjs --test src/canvas/editor/components/MaterialNode/ConfigPanel/cascadeMenuAim.test.mjs`，退出码为 1（5 项中 3 项业务断言失败：参数化斜移断言 `actual: 'committed', expected: 'deferred'`、停顿断言 `actual: 'committed', expected: 'deferred'`、真实 DOM 断言 `actual: ['wf-cascade-model-mj-v7'], expected: ['wf-cascade-model-muse-image']`）。
- 恢复后通过：恢复 `isMovingTowardSubmenu` 后同一命令与输入 5/5 全部通过，退出码为 0。

### 媒体查看器三列模型级联菜单斜向误切换（兄弟路径）

- 输入范围：品牌列向型号列（`left: 180, top: 0, right: 430, bottom: 340`）斜向移动轨迹 `(60,220)->(110,175)` 与纯纵向移动轨迹 `(70,120)->(70,160)`。
- 性质：斜向跨列移动延后并可在进入型号列时取消，纯纵向移动 0ms 立即切换。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/cascadeMenuAim.test.js`
- 撤回后失败：仅撤回 `cascadeMenuAim.js` 中 `isMovingTowardSubmenu` 核心判定（直接返回 `false`）后运行 `node --test src/media-viewer/cascadeMenuAim.test.js`，退出码为 1（斜向保护断言 `false !== true`）。
- 恢复后通过：恢复 `isMovingTowardSubmenu` 后同一命令与输入 2/2 全部通过，退出码为 0。
