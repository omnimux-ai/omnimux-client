# Spec: `omnimux-social` 手机设备界面 Apple 风格简化与手机优先重构（Issue #1074）

## 背景与目标

在 PR #1072 建立的独立 `手机设备` 工作台基础上，按用户要求优化设备 UI：**优先显示手机**、**默认简化非必要元素**、**能图标的图标化**，并在严格复用本仓 `dsh-ui-kit` 与宿主 `--dsw-alias-*` / `--dsw-specific-*` 语义 Token 的前提下引入 Apple 硬件展示式的极简视觉层级（保持列表零后台 MJPEG/截图轮询约束）。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：调整 `omnimux-social` 前端设备视图模型排序及 `DevicesTab`、`DeviceCard`、`DeviceTable`、`DeviceInspectorDrawer`、`DeviceScreenModal`、`LocalDeviceConnectModal`、`icons.jsx`、`locales.js` 与 `styles.js` 的默认展示密度、图标化交互和 Apple 风格层级；不改变任何后端 HTTP 路由、持久化 Schema、`ctx.tools` 契约、#857 权限守卫或独占租约逻辑，并继续禁止列表页常驻多路实时画面流。

### 对标 1：既有多设备工作台基线与 Apple 设备展示规范

- 来源：plugins/plugins/omnimux-social/src/client（配合公开 Apple HIG 交互结构与 Xcode Devices / macOS Finder 硬件网格思路）
- 固定版本：197298972a7a91b33e3217ee49aaa672adc6f25a
- 证据引用：specs/social-devices-workbench.spec.md#L1-L80
- 证据等级：source-read
- 借鉴点：列表页聚焦「硬件实体识别 + 就绪度优先级 + 单步直达投屏」，将大尺寸简洁 iPhone 轮廓与当前已绑平台应用角标作为卡片视觉主角；次级通道/出口/分组标识收进统一图标的 Tooltip，运维表单与 5 步诊断统一归入 `DeviceInspectorDrawer`；批量运维条收拢为轻量悬浮胶囊。
- 不采用及原因：不引入 Apple SF Symbols 字体/SVG 私有资产，也不在列表卡片内直接拉取 MJPEG 或高频截屏流；Web 环境须使用自绘 `currentColor` 矢量图标并遵循既有 Issue #2002 通道不争抢约束，真实画面与截图保留在按需打开的 `DeviceScreenModal` 中。
- 反面样本或已知限制：Issue #1061 初版 `DeviceCard` 将边框元信息盒与双文本操作栏直接平铺在每张卡片内，造成轻量工作区呈现重后台表单感、长设备名被挤压截断、且仅 `32x32` 手机图标退居角落，无法直观突出物理手机与一键投屏入口。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
|---|---|---|---|---|
| 方案 A（基于现状最小改动：仅微调 `DeviceCard` 边距与隐藏 `1` 至 `2` 个字段） | 改动行数最少，几乎无需调整既有卡片排版样式 | 卡片仍被嵌套边框盒与底部文字按钮主导，手机图形依然偏小，工具栏/表格/批量条文字冗余未解决 | 在 `5+` 台设备网格中视觉扫视仍以文本卡片为主，无法达到手机主体优先与 Apple 极简交互目标 | 放弃 |
| 方案 B（推荐方案：硬件画框主舞台 + 按状态优先排序 + 图标化控件 + 去嵌套边框） | 手机硬件居中且直达投屏，标题不再被挤压，全页面遵循 `空间优先于线条` 与统一图标语法，不改动任何服务端/工具契约 | 需重写 `DeviceCard`、收紧工具栏/表格/批量胶囊/投屏框控制区并新增对应排序与简化断言测试 | 若用户在仅 `12px` 图标按钮下无法识别功能，必须为所有纯图标按钮强制绑定 `IconButton` / `Tooltip` 与清晰 `aria-label`，且状态标识严禁仅靠颜色区分 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若在无头 Chromium 浅/深色及 `390x844` 窄屏实测中出现图标对比度不足（`< 3:1`）、设备名仍截断、悬浮菜单或批量胶囊遮挡、或任意既有 `omnimux-social` 单测/E2E 断言破坏且无法在不弱化契约的前提下修复，则回退卡片或工具栏受影响布局。
- 最小实验：先在仓库外交付并实拍验证包含改前/改后切换、浅/深色及 `1440x900`/`390x844` 视图的高保真交互 HTML 演示，确认零横向溢出与层级清晰后再修改工作树源码，随后跑通编译后真实 Chromium 截图逐张验收。
- 原创与许可证声明：全部新增图标、样式与 React 组件均为原创实现，遵守本仓 AGPL-3.0-or-later 许可；未复制第三方代码或 Apple 专有图标资产。

## 假设

- 将设备按 `in_use`、 `ready`、 `needs_action`、 `maintenance`、 `offline` 的手机优先顺序排列，并以垂直 iPhone 硬件轮廓作为卡片主角、去除卡内嵌套边框网格与冗余默认值占位（如 `未配置备注`、 `常规分组`、 `0 个账号` 及卡片正面的原始回环地址），可在不丢失任何排障或配置功能（保留在 Tooltip、`DeviceTable` 悬停提示及 `DeviceInspectorDrawer`）的前提下大幅降低认知噪声。
- 将视图切换、全量巡检、表格行动作、批量悬浮胶囊与投屏辅助按钮图标化并统一配备 `aria-label` 与 `Tooltip`，配合非纯颜色的状态图标+文案提示，能够兼顾界面极简度与可访问性。

## 证伪方式

- 在隔离工作树中通过 `devices-workbench.e2e.test.js`、`ios-device-ui.test.js`、`ios-device-flow.e2e.test.js`、`ui-audit-p0.test.js` 验证：优先排序严格生效、简化后的卡片默认不再打印冗余占位词与原始端口、`IconButton` 与图标切换控件均具备可访问名称、字体不低于 `12px`，且不改动或弱化任何既有功能断言。
- 通过 `verify:dsw-tokens`、`guard:popover`、`lint:i18n` 与编译后 `ego-browser` 在 `1440x900`（浅/深色、卡片/表格、多选批量胶囊、打开态菜单）、`900x800` 及 `390x844` 下逐张核查截图，验证零控制台错误与零横向溢出。
