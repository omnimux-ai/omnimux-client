# `omnimux-social` 阶段 2 Apple 风格分栏设备工作台与外部驱动 UI 规格书

> 关联工单：#1083
> 前置阶段：#1081 / PR #1082（后端 Unix Socket 客户端、多实例注册表与驱动路由层）

## 假设

1. 将设备管理主界面重构为「左侧 macOS Finder 极简列表 + 右侧无框钛金属手机界面窗口墙」，并去掉外层矩形卡片盒框、常驻方形复选框、霓虹黄框和底部双行橙色横幅，可以显著提升真机画面辨识度与扫读效率。
2. 窗口墙缩略图采用可见区域感知（`IntersectionObserver` + `document.visibilityState`）的错峰快照轮询，点击「大屏操控」后再在弹窗内建立单设备实时流或高频快照，可以在不触碰 Chromium 单域长连接上限且不压垮 WDA / Unix Socket 守护进程的前提下展示真机界面。
3. 在 `LocalDeviceConnectModal`、`DeviceInspectorDrawer` 和 `DeviceScreenModal` 中如实映射 `driverBackend`、`controlMode`、`instanceName`、`profileExpiresAt` 与 `doctorSnippet`，可在不采集 Apple ID、2FA 或锁屏密码的前提下覆盖 iOS 17-26 WDA 托管与 iOS 27+ Native 零 WDA 全链路操作。

## 证伪方式

1. 自动化单元与集成测试若出现任一以下现象则判定实现不合格：
   - 健康设备默认画面出现驱动角标、空备注占位或原始 `host:port` 字符串；
   - `主力 15 Pro` 描述文件即将过期（<=24h）时仍渲染底部双行横幅，或 `余 Nh` 气泡弹窗缺少 `复制命令` / `查看诊断`；
   - `测试 16`（待签名/待处理）无法从窗口或侧栏直接跳转至 `诊断日志` 页签；
   - `iphone_control` + `USB` 模式下 `配置网络` 仍暴露本地 `WDA / MJPEG` 端口输入，或切回 `wda_direct` 后未恢复；
   - iOS 27+ Native 模式下 `DeviceScreenModal` 仍提供 `实时画面 / 截图模式` 切换、启用 `唤醒` 或在点击 `推送媒体` 时触发文件上传/导入请求；
   - 存在 `UI01`–`UI12`、`verify-dsw-tokens`、`guard-no-transparent-popover`、`lint:i18n` 或 `workspace-check` 失败。
2. 在隔离工作树中将真实 React 组件打包挂载至 `ego-browser`，验证亮/暗双主题、`余 Nh` 气泡与 `批量操作` 菜单不透明无裁剪、`多选` 双端同步、抽屉配置/诊断、Native 大屏操控及 `390px` 窄屏。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：仅重构 `plugins/plugins/omnimux-social/src/client/` 下的设备管理工作台组件、样式、文案与前端测试，不修改后端驱动契约，不引入新依赖包，不改变表格视图、批量接口或删除解绑安全守卫。

### 对标 1：`Derrors/iphone-control`

- 来源：`Derrors/iphone-control`
- 固定版本：`v0.5.2`（commit `b876d4d422493e62a7153587f672c20120dd749b`）
- 证据引用：`crates/ictl-protocol/src/{snapshot.rs, request.rs}` 与 `specs/social-iphone-control-adapter.spec.md`
- 证据等级：source-read
- 许可证核验：仓库零拷贝、零打包上游代码或二进制；前端仅消费阶段 1 适配器已归一化的 HTTP/JSON 字段（`activeBackend`、`controlMode`、`instanceName`、`profileExpiresAt`、`doctorSnippet`）。
- 借鉴点：区分 iOS 17-26 WDA 托管与 iOS 27+ Native 零 WDA 的能力边界；终端命令（`brew install Derrors/tap/iphone-control`、`iphone-control setup`、`iphone-control sign`）仅做可复制引导，零凭据输入。
- 不采用及原因：不提供 `云机群控`、`批量搜索`、`续费` 或托管式自动安装/解锁按钮，避免虚构未交付能力或触及凭据风险。
- 反面样本或已知限制：Native 模式下无 MJPEG 透传与相册自动写入能力，UI 必须显式显示快照模式说明、禁用 `唤醒` 并在推送媒体时给出内联手动导入提示。

### 对标 2：本仓 `omnimux-social` 阶段 1 基线与 Apple HIG 规范

- 来源：`plugins/plugins/omnimux-social/src/client/` 与 `plugins/docs/contracts/ui-copy-naming.md`
- 固定版本：基线 commit `9de85441b`
- 证据引用：`plugins/plugins/omnimux-social/src/client/{DevicesTab.jsx, DeviceCard.jsx, DeviceInspectorDrawer.jsx, DeviceScreenModal.jsx, LocalDeviceConnectModal.jsx, styles.js}`
- 证据等级：source-read
- 许可证核验：仓内自有代码（AGPL-3.0-or-later），复用 `dsh-ui-kit` 与 `@deepseek-ai/dsh-client-ui-primitives` 共享组件。
- 借鉴点：复用既有 `Drawer`、`ModalDialog`、`DropdownSelect`、`SearchField`、`Menu`、`Tabs`、`ConfirmModal` 与语义 `--dsw-alias-*` Token，保持 `zh`/`en` 双语键严格对齐与 `UI01`–`UI12` 合规。
- 不采用及原因：弃用外层带分割线的后台矩形卡片和常驻复选框，避免窗口墙堆砌框线和视觉噪音；同时放弃浮层 `backdrop-filter`，严格满足 `guard-no-transparent-popover` 不透明浮层门禁。
- 反面样本或已知限制：缩略图墙轮询须感知可见性与页面显隐状态，防止离屏窗口持续消耗 IPC 资源；真机 iOS 17-26 与 iOS 27+ 端到端连测尚未执行，待合入后在真机环境单独核验。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：保持原单栏线框卡片网格） | 改动面积小 | 无法直接浏览手机实时画面，缺少左列表快速定位，阶段 1 外部驱动字段无 UI 入口 | 多机并行运维时定位慢、Native/WDA 限制无法感知 | 放弃 |
| 方案 B（盒式分栏卡片：左侧常驻复选框 + 右侧带框线卡片与底部双行警示条） | 结构接近参考云手机后台 | 框线嵌套重，单机告警拉高整行高度破坏对称，视觉偏后台表单 | 含到期告警设备与健康设备底栏错位或产生大量空白 | 放弃 |
| 方案 C（Apple 风格分栏工作台：Finder 侧栏 + 无框钛金属机身墙 + 悬浮胶囊底栏 + `余 Nh` 气泡） | 机身画面成为主体，所有设备严格等高对称，告警按需展开且完整适配外部驱动 | 需同步调整 `styles.js`、`DeviceCard`、`DevicesTab` 及相关选择器测试 | 需在 `dsh-ui-kit` 与 `UI01`–`UI12` / 浮层不透明门禁下精确落地 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若真实宿主或窄屏渲染中出现无框机身焦点环裁切、气泡弹窗透底或越界、缩略图轮询导致 IPC 积压或任何既有 `omnimux-social` 回归失败，须立即修正或调整布局细节。
- 最小实验：执行 `omnimux-social` 全量单测与 E2E（含新增分栏工作台与外部驱动 UI 回归）、`build:all`、`test:ui`、`verify:dsw-tokens`、`guard:popover`、`lint:i18n`、`verify:stages`、`verify-anti-slop`、`verify-decision-research`、`verify-tracked-media`、`workspace-check --check`，并在 `ego-browser` 中对真实 React 组件进行亮/暗双主题、气泡/菜单打开态、抽屉/弹窗与 `390px` 窄屏实测截图核查。
- 原创与许可证声明：本阶段新增与修改源码、样式、测试均为本仓原创实现，无第三方源码或二进制拷贝。

## 回归验证

### DeviceScreenModal 切回 wda_direct 残留 Native 状态

- 输入范围：`DeviceScreenModal` 初始设备为 `activeBackend: 'iphone_control'`、`controlMode: 'native'`，随后 `POST /devices/:id/connect` 返回仅含 `device: { activeBackend: 'wda_direct' }`（无顶层 `activeBackend` 与 `controlMode`）的响应。
- 性质：切换至 `wda_direct` 后必须立即退出 Native 快照锁定、恢复 MJPEG 切换控件并重新启用唤醒按钮。
- 属性用例：`plugins/plugins/omnimux-social/src/client/ios-device-ui.test.js`
- 撤回后失败：仅撤回 `DeviceScreenModal.jsx` 的 `res?.device?.activeBackend` 回退与 `wda_direct` 清空 `controlMode` 分支后运行 `node --test plugins/plugins/omnimux-social/src/client/ios-device-ui.test.js`，16 项中 15 项通过、1 项失败（`exits stale Native mode in DeviceScreenModal` 未通过，模态框残留 Native 状态）。
- 恢复后通过：恢复修复后运行同一命令，17/17 全部通过，退出码为 0。

### DeviceScreenModal 关闭后残留捕获阶段 Escape 监听

- 输入范围：通过 `ModalHarness` 挂载常驻 `DeviceScreenModal`，打开选应用浮层（`appPickerOpen: true`）后将 `open` 切为 `false`，再向 `document` 派发 `keydown` `Escape` 事件；同目录排查显示 `DeviceScreenModal.jsx` 是唯一注册捕获阶段（`true`）`keydown` 监听的组件。
- 性质：弹窗关闭时必须重置 `appPickerOpen` 与 `textDrawerOpen` 并卸载捕获阶段 `Escape` 与 `pointerdown` 监听，后续全局 `Escape` 必须正常到达冒泡阶段监听。
- 属性用例：`plugins/plugins/omnimux-social/src/client/ios-device-ui.test.js`
- 撤回后失败：仅撤回 `DeviceScreenModal.jsx` 中 `!open || !deviceId` 的 `setAppPickerOpen(false)` / `setTextDrawerOpen(false)` 重置及 `!open || !appPickerOpen` 监听守卫后运行 `node --test plugins/plugins/omnimux-social/src/client/ios-device-ui.test.js`，19 项中 18 项通过、1 项失败（`ios-device-ui.test.js:1360` 触发 `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 0 !== 1`，`postCloseEsc` 为 `0` 而非 `1`）。
- 恢复后通过：恢复 `DeviceScreenModal.jsx` 后重跑同一命令，19/19 全部通过，退出码为 0。

### 共享样式类 .omnimux-social-device-panel 恢复防回归

- 输入范围：`plugins/plugins/omnimux-social/src/client/styles.js` 导出的样式字符串 `STYLES`，以及引用该类的 `AccountInspectorDrawer.jsx`、`AddAccountModal.jsx`、`LocalDeviceConnectModal.jsx` 共 3 个兄弟组件。
- 性质：顶层 `.omnimux-social-device-panel` 样式规则（含 `border-radius: var(--dsw-radius-md)` 等基线声明）必须持续存在，避免投屏弹窗改版误删影响其他设备登录与手动探活面板。
- 属性用例：`plugins/plugins/omnimux-social/src/client/ios-device-ui.test.js`
- 撤回后失败：仅撤回 `styles.js` 中 `.omnimux-social-device-panel` 规则块后运行 `node --test plugins/plugins/omnimux-social/src/client/ios-device-ui.test.js`，`ios-device-ui.test.js:1367` 触发 `ERR_ASSERTION`（`operator: 'match'`，未匹配到 `/\.omnimux-social-device-panel\s*\{[^}]*border-radius:\s*var\(--dsw-radius-md\);/`）。
- 恢复后通过：恢复 `styles.js` 后重跑同一命令，19/19 全部通过，退出码为 0。

## 旧标准变更

- `plugins/plugins/omnimux-social/src/client/devices-workbench.e2e.test.js` :: `completes empty -> Wi-Fi probe & register -> table toggle -> batch 202 -> drawer maintenance/diagnose -> screen media push -> remove`
  - 原断言：在 `DeviceScreenModal` 的 `document.body` 范围查找文本等于 `zh.close` 的底部页脚按钮并点击关闭弹窗。
  - 变更理由：按根目录 `DESIGN.md` v3.0.0 与居中手机投屏改版要求，常态投屏窗口已移除底部重复文字「关闭」页脚栏，仅保留顶栏右上角关闭图标按钮（`[data-screen-close="true"]`），其 `aria-label` 仍保持为 `zh.close`。
  - 新期望证据：断言改为定位 `[data-screen-close="true"]` 并校验 `getAttribute('aria-label') === zh.close` 后点击关闭弹窗，继续走完后续抽屉网络页签删除确认链路；运行 `node --test plugins/plugins/omnimux-social/src/client/devices-workbench.e2e.test.js` 结果 2/2 全部通过。
