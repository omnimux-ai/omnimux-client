# Spec: `omnimux-social` 本地 iOS 设备 WDA 低延迟调优、复合 `observe` 与 `ScreenTrust` 批处理（Issue #1068）

## 一、背景与改造范围

当前 `omnimux-social` 已打通本地 iOS 真机（USB / Wi-Fi / CoreDevice IPv6 ULA）的 WebDriverAgent (WDA) 控制链路，但在自动化操控社媒 App 时存在三处明显耗时瓶颈：

1. **WDA 默认静止等待与无界抓取**：`ensureSession()` 未向 WDA 下发低延迟会话参数，强动画信息流页面易触发 `waitForIdleTimeout`（默认 10s）与全深度无障碍树遍历。
2. **感知载荷过大且多请求串行**：Agent 仅能通过 `remote_action: 'source'` 拉取原始 `/source?format=json` 全量树，且 `/screenshot` 始终返回全分辨率 PNG，缺乏带编号的精简可见控件清单与 1x 低体积图像。
3. **单步往返开销高**：`remote_action` 每次只执行 1 个原子动作，「点击输入框 -> 输入 -> 提交」或连续多键点击必须经历多轮 HTTP 与 LLM 推理往返。

本次改造在不引入新第三方依赖、不破坏现有 WDA `/wda/import-media`、MJPEG 投屏、SSRF 私网校验证明、`Device Lease` 与 `#857 agent_usable=false` 权限防线的前提下，落地以下三项 P0 能力：

- **P0 #1（WDA 会话低延迟配置）**：导出 `WDA_LOW_LATENCY_SETTINGS` 并在 `ensureSession` 及首次会话复用时自动下发 `POST /session/:sid/appium/settings`，失败时仅告警降级不阻断业务；同步提供显式 `updateSettings` 与 `getPageSource({ excludedAttributes })`。
- **P0 #2（复合 `observe` 与编号 `ElementList`）**：在宿主机侧并发拉取精简参数后的 `/source`、当前前台应用、缓存或实测 `screenInfo` 与可选截图；过滤容器、不可见元素、软键盘按键及重复嵌套节点后生成 1-based 编号清单（`elements` + `elementSummary` + `keyboardVisible` + `focusedElement`）；在 macOS 上通过系统 `/usr/bin/sips` 将截图下采样为 1x 逻辑宽度的 JPEG（失败或非 macOS 自动回退原始 PNG）。
- **P0 #3（`batch_actions` + `ScreenTrust` + 拟人化 W3C `tapPoints`）**：新增 `batch_actions`（HTTP `POST /omnimux/social/devices/:id/batch-actions` 与 `social_devices_manage` action）；驱动层以三态 `ScreenTrust`（`as_observed` / `focus_only` / `unknown`）逐条校验信任边界，在安全边界内将连续点击通过单次 W3C `POST /session/:sid/actions` 合批下发（保留社媒场景所需的微幅坐标抖动与随机按压/间隔停顿），在可能引起切页或布局失效处截断并清掉过期 `observationId` 缓存。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture, contract
- 决策边界：降低 `omnimux-social` 本地 iOS 设备自动化的感知体积与动作往返延迟；保持现有 WDA HTTP 接口、`/wda/import-media`、MJPEG 流、CoreDevice IPv6 ULA/私网 SSRF 校验、`Device Lease` 独占租约与 `agent_usable=false` 权限隔离不变，且保持单批动作符合社媒平台拟人交互边界；验收指标为合批连续点击仅发起 1 次 `/actions` RPC、高风险布局变更处精准截断、`observe` 裁剪不可见与键盘噪声并输出稳定编号索引，以及 `/appium/settings` 不可用时优雅降级。

### 对标 1：DanielOu1208/stardive

- 来源：DanielOu1208/stardive
- 固定版本：815b8255fb0d6743f9f96d72a867d6915a1f0058
- 证据引用：https://github.com/DanielOu1208/stardive/blob/815b8255fb0d6743f9f96d72a867d6915a1f0058/Core/AgentLoop/Sources/AgentLoop/ScreenTrust.swift https://github.com/DanielOu1208/stardive/blob/815b8255fb0d6743f9f96d72a867d6915a1f0058/Core/RunnerClient/Sources/RunnerClient/ElementList.swift https://github.com/DanielOu1208/stardive/blob/815b8255fb0d6743f9f96d72a867d6915a1f0058/vendor/VENDORED.md
- 证据等级：source-read
- 许可证核验：Apache-2.0（仅借鉴架构分层、可见元素裁剪与三态信任机设计思想，未复制任何 Swift 源码或资产）
- 借鉴点：客户端可见元素裁剪与 1-based 编号策略（剔除纯布局容器、软键盘按键、小于 4pt 不可见节点及冗余嵌套文本）、三态 `ScreenTrust`（`as_observed` / `focus_only` / `unknown`）约束单次观察可连跑范围（键盘按键保持可信，输入框聚焦后仅放行 `type`/`pasteboard`/`enter`/`wait`，其余切页动作后立即截断），以及连续点击合并单次触控 RPC 的批处理模式。
- 不采用及原因：不采用端侧语音抢跑（`startsWhileSpeaking`）以防社媒多账号误操作；不采用固定 40ms/100ms 无抖动连点，改为保留控件安全内缩框内的随机偏移与停顿区间以降低社媒风控风险；不将 WDA 替换为强依赖私有 XCTest API 的 `iCTRL` Runner，以免丢失 `/wda/import-media` 并增加 iOS/Xcode 版本维护成本。
- 反面样本或已知限制：Stardive `vendor/VENDORED.md` 明确记录 `tap_points` 放弃了系统弹窗避让与命中描述，且一批发出后不可中途打断；同时 `iCTRL` 强依赖 iOS 27 / Xcode 27 私有 API，不适配多版本本地真机矩阵。

### 对标 2：appium/WebDriverAgent

- 来源：appium/WebDriverAgent
- 固定版本：30aac069ecf7891fe1673482d3e962b181e714b5
- 证据引用：https://github.com/appium/WebDriverAgent/blob/30aac069ecf7891fe1673482d3e962b181e714b5/WebDriverAgentLib/Utilities/FBSettings.m https://github.com/appium/WebDriverAgent/blob/30aac069ecf7891fe1673482d3e962b181e714b5/WebDriverAgentLib/Utilities/FBSettingsHandler.m https://github.com/appium/WebDriverAgent/blob/30aac069ecf7891fe1673482d3e962b181e714b5/WebDriverAgentLib/Utilities/FBScreenshot.m https://github.com/appium/WebDriverAgent/blob/30aac069ecf7891fe1673482d3e962b181e714b5/WebDriverAgentLib/Commands/FBDebugCommands.m https://github.com/appium/WebDriverAgent/blob/30aac069ecf7891fe1673482d3e962b181e714b5/WebDriverAgentLib/Utilities/FBW3CActionsSynthesizer.m
- 证据等级：source-read
- 许可证核验：BSD-3-Clause（仅核对公开 WDA HTTP/W3C 协议字段与返回值契约，未复制任何 Objective-C 代码）
- 借鉴点：在现有 WDA 会话上通过 `POST /session/:sid/appium/settings` 设置 `waitForIdleTimeout: 0`、`animationCoolOffTimeout: 0`、`snapshotMaxDepth: 40`、`boundElementsByIndex: true`、`shouldUseCompactResponses: true`、`screenshotQuality: 2`、`includeHittableInPageSource: false`；通过 `GET /source?format=json&excluded_attributes=...` 在设备端剔除 `nativeFrame` / `traits` / `customActions` 等重属性；通过单个 `POST /session/:sid/actions` 请求内串联多个指针移动/按下/停顿/抬起步骤实现原生多点合批。
- 不采用及原因：不期望仅靠 `screenshotQuality=2` 让 `/screenshot` 直接输出 JPEG（WDA `FBScreenshot.m` 会通过 `FBImageProcessor` 统一转为 `UTTypePNG`），因此 1x JPEG 压缩必须在宿主机端完成。
- 反面样本或已知限制：WDA 默认 `waitForIdleTimeout=10` 与 `animationCoolOffTimeout=2` 在强动画社媒列表上会引发数秒级阻塞；同时不同来源编译的 WDA Runner 可能裁剪部分 settings 字段，需要宿主机客户端对 `/appium/settings` 返回非 2xx 时做非致命告警降级。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 仅保留单步 WDA 调用与原始 `/source`，改动最少 | 无法减少多轮 HTTP/LLM 往返，全分辨率 PNG 与完整 JSON 树耗时高 | 连续点击或「聚焦+输入+提交」场景延迟无实质改善 | 放弃 |
| 方案 B（在现有 WDA 上落地 P0 三项） | 零新增运行时依赖，兼容现有 WDA 相册导图与 MJPEG，显著降低多步交互与感知开销 | 宿主机需裁剪无障碍树并调用系统 `sips`；旧 WDA 若缺 `settings` 端点需降级 | 在纯 WebView 稀疏无障碍树页面仍需保留坐标 `tap(x,y)` 兜底；Linux 宿主机需回退原始 PNG | 采用 |
| 方案 C（全量替换为 `iCTRL` 自定义 Runner） | 底层可完全绕开 WDA 直接调用私有合成触摸与有界 snapshot | 丢失 `/wda/import-media` 与现有 WDA 部署生态，强绑定最新 Xcode 私有 API，维护成本极高 | iOS/Xcode 小版本升级即可能使私有 selector 失效 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若 `/appium/settings` 失败导致常规 `tap`/`actions` 中断、或 `ScreenTrust` 允许切页后继续执行未确认点击、或 `agent_usable=false` 设备仍可通过 `observe` / `batch_actions` 被 Agent 调用，则推翻当前实现。
- 最小实验：在本地无真机测试夹具中分别运行 `ios-fast-automation.test.js`（校验 settings 自动下发与 404 降级、`ElementList` 裁剪、`sips` 压缩及清理、单 RPC 4 键合批与 `focus_only`/`unknown` 截断）与 `device-permission-lease.test.js`（校验 `agent_usable=false` 与 UI 独占租约阻断）。
- 原创与许可证声明：全部改动均为 `omnimux-social` 原创 JavaScript 实现，未复制任何第三方源码或静态资产。

## 接口与安全边界

1. **`social_devices_manage` 与 HTTP 路由同源**：
   - 新增 `observe` 对应 `GET/POST /omnimux/social/devices/:id/observe`。
   - 新增 `batch_actions` 对应 `POST /omnimux/social/devices/:id/batch-actions`。
   - `remote_action` 增量支持 `enter` 与 `tap.elementIndex`。
2. **权限与租约守卫**：
   - `observe` 与 `batch_actions` 在 `device-actions.js` 均执行 `ctx.assertDeviceIdsUsableForCaller([deviceId], caller)`。
   - `caller === 'agent'` 调用 `batch_actions` 时额外校验证明设备未被 `ownerCaller === 'ui'` 或 `purpose === 'publish'` 租约占用。
   - 所有 HTTP 路由继续经过 `auth: 'required'` 与本地写防线。

## 假设

通过在不修改上游 WDA 源码的前提下组合会话级 `/appium/settings` 降噪、宿主机侧 `ElementList` 过滤与 1x JPEG 下采样，以及基于 `ScreenTrust` 状态机的 W3C `/actions` 单次多点合批，可以在完整保留现有 WDA 相册导入、MJPEG 投屏、CoreDevice 隧道与 `agent_usable` 安全防线的同时显著降低 iOS 自动化轮次与单步延迟。

## 证伪方式

通过 `plugins/plugins/omnimux-social/src/devices/ios-fast-automation.test.js`、`device-permission-lease.test.js`、`ios-driver.test.js` 及 `verify:tools` / `test:agent-tools` / `verify:decision-research` 门禁实测验证：若撤回 `ScreenTrust` 截断规则导致切页按钮后后续点击未被拦截，或撤回 `agent_usable` / 租约守卫导致 Agent 越权执行 `observe` / `batch_actions`，或 `/appium/settings` 404 导致会话建连失败，则测试必败并证伪对应设计。
