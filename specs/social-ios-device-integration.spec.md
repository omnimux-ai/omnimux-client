# Spec: `omnimux-social` 本地 iOS 手机设备接入与账号登录/发布打通（Issue #856）

## 一、背景与需求重定义

1. **宿主收敛而非复活退役插件**：`omnimux-pibrowse` 已在 `#583` 退役，其账号矩阵、指纹浏览器驱动抽象（`driver.js`）、10 平台发布编排器（`orchestrator.js`）与风控守卫（`risk/controller.js`）已统一并入 `omnimux-social`。因此手机设备能力应作为 `omnimux-social` 的**第二执行通道**接入，与浏览器通道共享同一套账号实体、权限锁（`agent_usable` UI-Only）、发布状态机与风控审计体系。
2. **以账号为一等实体、物理设备做独占租约**：
   - 支持一台本地 iPhone 绑定多个社媒账号（跨平台或同平台），但交互入口始终围绕账号的「添加」「启动」「发布」展开；
   - 与浏览器容器可并发不同，物理设备同一时刻只有单一屏幕与前台 App，因此引入**设备级独占锁（Device Lease）**与发布串行队列（按 `device:<deviceId>` 串行），防止并发抢屏与串号误发；同机多同平台账号在一致性检查中显式发出风险提示。
3. **本地真机边界与诚实设计**：
   - 本地物理 iPhone 只能先经 USB / Wi-Fi 发现并纳管后再绑定账号，不能伪造不存在的本地设备；
   - 未越狱本地 iPhone 无法由桌面端强制注入带账密的 Socks5 代理，因此本地设备不提供无效代理表单，改为提供「网络出口备注 / Exit Tag」参与同平台出口冲突检测与风控隔离；Socks5 代理表单留待未来「云设备」启用；
   - 「云设备」在界面与服务端均保留显式占位：UI 不可选，后端接口拒绝 `provider: 'cloud'` 并返回 `provider-unavailable`。

## 二、对标研究与技术方案

- **对标来源**：
  - `Git-Agni/prod-FARM-IOS-Core`（Apache-2.0）：验证了通过轻量 Node.js `fetch` 直连 WebDriverAgent（WDA）REST（默认端口 `8100`）、MJPEG 视频流（默认端口 `9100`）、`/wda/import-media` 写入系统相册与 `libimobiledevice` (`iproxy`) USB 转发的技术路线，省去 PostgreSQL 与 Appium 中间层；
  - Apple `xcrun devicectl`（CoreDevice JSON v5）：宿主机原生发现已配对 USB（`wired`）与局域网 Wi-Fi（`localNetwork`）物理 iOS 设备，提取 `udid`、`coreDeviceId`、`marketingName`、`osVersionNumber`、`pairingState` 与 `developerModeStatus`，支持回退 `idevice_id -l`；
  - 本仓 `omnimux-social` 既有 `SocialDispatcher` + `PublishOrchestrator` 双面同源架构。
- **两类执行环境模型**：
  - `runtimeKind: 'browser'`（默认值，兼容全部存量账号）：绑定 `profileId` + `proxyId`；
  - `runtimeKind: 'device'`：绑定 `deviceId`、`deviceProvider: 'local'`、`deviceOs: 'ios'`，按平台映射到对应 iOS App Bundle ID（`IOS_PLATFORM_BUNDLE_IDS`）。

## 三、核心架构与接口契约

### 1. 存储与模块划分（`plugins/plugins/omnimux-social/src/`）

- `src/constants.js`：新增 `RUNTIME_KINDS`、`DEVICE_PROVIDERS`、`DEVICE_OS_LIST`、`DEVICE_TRANSPORTS`、`DEVICE_STATUSES`、`IOS_PLATFORM_BUNDLE_IDS`，`SOCIAL_TOOL_NAMES` 新增 `social_devices_manage`（共 11 个工具）。
- `src/paths.js`：新增 `devicesFile`（`$DSH_HOME/omnimux/social/devices.json`，权限 `0o600`）。
- `src/devices/store.js`：原子读写设备台账，拒绝 `provider: 'cloud'`，自动分配不冲突的 `wdaPort`（`8100+`）与 `mjpegPort`（`9100+`）。
- `src/devices/ios-discovery.js`：宿主机工具链探针（区分 macOS 与非 macOS 不可用说明）、`devicectl` JSON / `idevice_id` 设备发现、以及严格局域网主机校验 `validateLanHost` / `validateDevicePort`。
- `src/devices/ios-wda-client.js`：WDA REST 客户端（`getStatus`、`ensureSession`、`getScreenInfo`、`getScreenshot`、`openMjpegStream`、`isLocked`、`wake`、`unlock`、`pressHome`、`tap`、`swipe`、`typeText`、`setPasteboard`、`launchApp`、`getActiveApp`、`getPageSource`、`importMedia`）。
- `src/devices/ios-driver.js`：管理 `iproxy` USB 转发子进程（`dispose` 全回收）、设备健康探活、设备独占租约（`interactive` / `login` / `publish`，`publish` 不可被强制抢占）、反控操作、应用唤起与已暂存媒体导入。
- `src/accounts/store.js` & `src/accounts/login-flow.js`：账号模型兼容 `runtimeKind`/`deviceId`；交互登录支持设备登录会话（`waiting_device_login` → `confirm_device_login` 确认导入并释放租约）。
- `src/engine/consistency.js` & `src/risk/controller.js`：对设备账号执行设备绑定、网络备注、同机同平台提醒及同平台出口冲突检测；`resolveExitKey` 为设备账号计算 `exit:<exitTag>` 或 `device:<deviceId>`。
- `src/publish/device-runner.js` & `src/publish/orchestrator.js`：设备发布按 `device:<deviceId>` 串行；`injectDraft` / `publishNow` 自动申请 `publish` 租约 → 写入已暂存媒体到手机相册 → 写入文案至剪贴板 → 拉起目标平台 App → 进入 `awaiting_confirm` (`handoffMode: 'device_assisted'`)，在用户完成投屏确认点发布后记账 `published` 并释放租约；WDA 媒体导入不支持时诚实进入 `needs_human_auth`（`device_media_import_manual`）。

### 2. HTTP 路由与 Agent 工具（双面同源）

- HTTP 路由（均经 `auth: 'required'`、`connection.requestRejection` fail-closed 与写操作 `assertLocalWrite`）：
  - `GET /omnimux/social/devices`、`GET /devices/discover`
  - `POST /devices`、`PATCH /devices/:id`、`DELETE /devices/:id`（需 `confirm: true`）
  - `POST /devices/:id/connect`、`POST /devices/:id/disconnect`、`GET /devices/:id/health`
  - `GET /devices/:id/screenshot`（PNG 安全响应头）、`GET /devices/:id/stream`（MJPEG 流透传并在 `res.on('close')` 中止上游）
  - `POST /devices/:id/action`、`POST /devices/:id/launch-app`、`POST /devices/:id/import-media`（仅接受 `mediaHash`）
  - `POST /accounts/login/:sessionId/confirm`（设备登录人工确认导入）
- Agent 工具：新增 `social_devices_manage` 覆盖上述设备能力，扩展 `social_accounts_manage` 与 `social_publish_manage` 参数与返回值。

### 3. 安全不变量（对照 `plugin-security-boundaries.md`）

1. Wi-Fi 连接主机 `validateLanHost` 仅放行私有 IPv4（`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`）、`127.0.0.1` 及解析到上述地址的 `.local` 主机，拒绝公网 IP、`169.254.0.0/16` 元数据地址、内嵌凭据、非 `1024..65535` 端口。
2. 所有 CLI 调用仅用 `execFile` / `spawn` 参数数组，禁用 shell 拼接；`devicectl` 临时 JSON 落盘于独立临时文件并在 `finally` 清理。
3. `/devices/:id/import-media` 只接收 `mediaStore` 已暂存并做过魔数校验的 `mediaHash`，严禁接收客户端传来的本地路径。
4. 错误输出、日志与 HTTP 响应经 `redact.js` 脱敏，严禁泄漏设备密码或凭据字段。

## 四、高保真演示与验证计划

- 高保真演示：`ui-demo/social-ios-device-demo.html`（同屏对照修改前后、亮/暗双主题、桌面宽屏与 `390px` 窄屏、添加账号双环境切换与云设备禁用态、USB/Wi-Fi 连接向导、iOS 投屏反控弹窗与运行环境本地设备区）。
- 测试覆盖：
  - 单元与安全边界测试：`src/devices/store.test.js`、`src/devices/ios-discovery.test.js`、`src/devices/ios-driver.test.js`、`src/publish/device-publish.test.js`、`src/client/ios-device-ui.test.js`；
  - 端到端全链路测试：`src/client/ios-device-flow.e2e.test.js`；
  - 真实浏览器渲染检查演示与编译后客户端（亮/暗双主题、`390px` 窄屏、打开态浮层）；
  - 全仓静态门禁：`build:all`、`bundle-lock`、`workspace-check`、`verify:dsw-tokens`、`verify:tools`、`test:agent-tools`、`verify:stages`、`verify:stage-scroll`、`verify:slots`、`guard:popover`、`check:boundaries`、`verify:product-baseline`、`verify:silent-catch`、`check:package-files`、`verify:licenses`、`verify:plugin-load`、`lint:i18n`、`verify-test-standard-declarations`、`verify-anti-slop`。

## 假设

- 同一本地物理 iPhone 允许绑定多个社媒账号（跨平台或同平台），但同一时刻只能有一个前台 App / 登录上下文活动，因此通过设备级独占租约（`Device Lease`）与按 `device:<deviceId>` 串行队列可防止多任务抢屏与串号误发。
- 本地未越狱 iPhone 经 USB (`iproxy`) 或局域网 Wi-Fi 与 WebDriverAgent (WDA) 通信即可完成相册推入、剪贴板预填、应用唤起与投屏反控，无需越狱伪造 Socks5 代理。

## 证伪方式

- 通过单元与集成测试验证 `Device Lease` 并发抢占返回 `device-busy`、非对称释放拒绝、串行发布队列顺序执行、`validateLanHost` 拒绝非私有 IPv4/公网/元数据地址、`WDA` 不支持 `/wda/import-media` 时降级为 `needs_human_auth`，以及 `agent_usable=false` 时阻断所有 AI 调用。
- 通过真实无头浏览器渲染编译后客户端，对照亮/暗双主题、桌面与 `390px` 窄屏、添加账号双环境切换与云设备禁用占位、USB/Wi-Fi 连接向导及投屏弹窗并核查零控制台报错。

## 旧标准变更

- `plugins/plugins/omnimux-social/src/client/social-stage.e2e.test.js` :: `runs complete account lifecycle through HTTP routes backed by plugin apply dispatcher`
  - 原断言：`assert.equal(SOCIAL_TOOL_NAMES.length, 10)`。
  - 必须变更的理由：本次在 `omnimux-social` 新增第 11 个受控 Agent 工具 `social_devices_manage`（与 `/omnimux/social/devices*` 路由双面同源，负责本地 iOS 设备发现、USB/Wi-Fi 连接、体检、反控、媒体推入与解绑），工具清单常量 `SOCIAL_TOOL_NAMES` 长度由 `10` 增至 `11`。
  - 新期望证据：`assert.equal(SOCIAL_TOOL_NAMES.length, 11)` 与 `assert.ok(SOCIAL_TOOL_NAMES.includes('social_devices_manage'))`，且 `verify:tools`、`test:agent-tools` 与 `social-stage.e2e.test.js` 全部通过。
