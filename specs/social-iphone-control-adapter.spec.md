# `omnimux-social` 外部 iOS 驱动适配器规格书（阶段 1）

> 关联工单：#1081
> 适用范围：`plugins/plugins/omnimux-social` 后端驱动层（不含前端 UI 改造，UI 与高保真演示在阶段 2 单独交付）。

## 假设

1. 将 `Derrors/iphone-control` 作为可选外部进程经本地 Unix Domain Socket NDJSON 接入 `omnimux-social` 现有 22 方法设备驱动契约，可以在零 Rust 源码/二进制入仓的前提下，补齐免 Xcode 签名托管、Linux + macOS 统一 USB 支持以及 iOS 27+ 原生零 WDA 控制能力。
2. 保留 `wda_direct` 为独立后端并通过组合路由器（`createDeviceDriverRouter`）按 `driverBackend`（`auto` / `iphone_control` / `wda_direct`）路由，可以在外部守护进程未安装或停服时维持既有直连 WDA 流程不中断。
3. 将 `DeviceLeaseManager` 抽离到路由器层独占持有，可以保证 `#857 agent_usable=false`、`maintenance` 维护模式与不可抢占的 `publish` 发布租约在双后端之间保持单一事实来源。

## 证伪方式

1. 若内置真实 Unix Domain Socket Fake Daemon 集成测试中出现以下任一情况，则当前实现不合格并须回退修正：
   - `ctl.sock` 为符号链接、宽松权限（如 `0666`/`0644`）、父目录组/其他可写或用户根内存在祖先符号链接时未触发 `insecure-socket` Fail-Closed 拦截；
   - `expect_udid` 未随设备指令发送，或多实例场景下两台设备的请求串台到错误实例 socket；
   - `driverBackend: 'auto'` 在外部 daemon 离线时未能回退到 `wda_direct`，或显式 `driverBackend: 'iphone_control'` 静默回退到 `wda_direct`；
   - iOS 27+ Native 模式下 `importStagedMedia` 未显式抛出 `media-import-unsupported` 或 `openMjpegStream` 未显式抛出 `stream-fallback-snapshot`；
   - 跨后端时 `publish` 租约可被 `disconnect` 抢占，或 `caller === 'agent'` 可绕过 `agent_usable=false` / `maintenance` 门禁。
2. 推分支后由既有 `omnimux-social` 单测、`iphone-control-adapter.test.js`、`build:all`、`bundle-lock.mjs` 与 `workspace-check.mjs --check` 全量校验。真机端到端连测（iOS 17-26 WDA 与 iOS 27+ Native）尚未执行，待合入后在真机环境单独核验。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：在 `provider: 'local'` 下新增向后兼容的可选字段 `driverBackend` 与外部 Unix Socket 适配器，严守零 Rust 代码入仓、零凭据接触（Apple ID / 2FA / 锁屏密码）与 Fail-Closed 套接字信任校验，阶段 1 完成后端 IPC、多实例注册表、适配器、路由器、契约文档与模拟守护进程全链路单测。

### 对标 1：`Derrors/iphone-control`

- 来源：`Derrors/iphone-control`
- 固定版本：`v0.5.2`（commit `b876d4d422493e62a7153587f672c20120dd749b`）
- 证据引用：`crates/ictl-protocol/src/{paths.rs, instance.rs, envelope.rs, request.rs, response.rs, snapshot.rs}`、`crates/ictl-daemon/src/{mjpeg.rs, core/dispatch.rs}`
- 证据等级：source-read
- 许可证核验：上游自有代码为 MIT，内部 vendored `plume_core`/`omnisette`/`apple-codesign` 为 MPL-2.0；`omnimux-client` 仓库不拷贝或打包任何上游源码或二进制，仅按公开 Unix Socket JSON 协议做进程间通信。
- 借鉴点：使用 `ctl.sock` NDJSON 单行协议、`expect_udid` 与 `cancel_on_close: true` 防误触与及时取消、多实例 `instances/*.env` 与 `registry-anchor.json` 只读路由、`MjpegStream` 原生字节透传以及 `WdaForward` 隧道复用 WDA 相册导入与剪贴板接口。
- 不采用及原因：不把 `iphone-control` 的任务审批流（`TaskOpen`/`TaskConfirm`）、自动解锁（`UnlockReset`）或系统服务编排（`launchd`/`systemd`）搬进 `omnimux-social`，避免与现有租约/风控治理层冲突以及引入凭据与提权风险。
- 反面样本或已知限制：一机一守护进程模型要求上层按 UDID 路由多实例；iOS 27+ Native 模式 `ScreenStream` 输出原始 Annex-B HEVC 而非 MJPEG，且无相册导入 IPC 原语，须显式降级为快照预览与 `media-import-unsupported` 人工交接。

### 对标 2：本仓 `omnimux-social` 既有 `PiBrowse` 外部运行时集成

- 来源：`plugins/plugins/omnimux-social/src/engine/` 与 `plugins/plugins/omnimux-social/src/paths.js`
- 固定版本：基线 commit `dce70945f`
- 证据引用：`plugins/plugins/omnimux-social/src/constants.js`（`PINNED_UPSTREAM`）、`plugins/plugins/omnimux-social/src/devices/ios-driver.js`（22 方法驱动契约）、`plugins/plugins/omnimux-social/src/paths.js`（`verifySocketTrust`）
- 证据等级：source-read
- 许可证核验：仓内自有代码（AGPL-3.0-or-later），无额外第三方源码引入。
- 借鉴点：阶段 1 沿用 `reuse_standalone` 思路优先复用用户本机已安装二进制与活跃守护进程，保持 22 方法驱动接口对上层 `device-actions.js` / `device-runner.js` / `http-routes.js` 零破坏，并维持 `config.json` 路径配置仅限本地/UI 修改。
- 不采用及原因：不能直接套用 `paths.js:verifySocketTrust()` 的强制父目录 `0700` 检查，因为外部 `iphone-control` 目录在部分系统为 `0755`（仅 `ctl.sock` 为 `0600`），因此新增专用 `verifyExternalSocketTrust()` 允许父目录 `0700`/`0755` 但强制拦截组/其他写权限、非本人属主、宽松套接字权限与用户根内祖先符号链接。
- 反面样本或已知限制：若将来引入托管下载安装器（阶段 2），须严格补齐固定版本 SHA-256 校验与上游许可证随附分发。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅维持现有 `wda_direct`） | 零新模块、零外部进程协议维护成本 | 强依赖 Xcode 手动编译签名，Linux 无法 USB 控机，面对 iOS 27+ 缺少原生零 WDA 路线 | 无 Xcode 环境或 iOS 27+ 设备无法接入 | 放弃（保留为回退后端） |
| 方案 B（内嵌/vendoring Rust 代码或直接调用 CLI `spawn`） | 单体部署表面看似完整 | 触及 MPL-2.0 混编与打包体积膨胀，CLI 频繁 `spawn` 延迟高且难以透传 `MjpegStream`/`WdaForward` | 高频观测/投屏卡顿，构建链复杂化 | 放弃 |
| 方案 C（外部独立二进制 + Unix Socket NDJSON 适配器 + 组合路由器） | 零 Rust 入仓、保留既有 22 方法与安全门禁、支持热回退与双模式能力映射 | 需维护 NDJSON 分帧、外部套接字安全校验与多实例只读路由 | 若上游调整 `WdaForward` 或 `TypeText` 握手语义须按版本探测修正 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若真机测试中 `Request::WdaForward` 首行握手或流断开行为与 `v0.5.2` 源码声明不符导致相册导入截断，或 `Request::TypeText { text: '', submit: true }` 不触发回车，则按实测结果修订桥接或显式标为不支持；若用户要求内置托管下载器或 `instance add/start/stop` 编排，须在阶段 2 重估范围与权限边界。
- 最小实验：通过 `src/devices/iphone-control-adapter.test.js` 启动真实 Unix Domain Socket Fake Daemon，完整跑通套接字安全、iOS 17-26 WDA + `WdaForward` + `MjpegStream`、iOS 27+ Native 降级、多实例路由与路由器回退/租约隔离矩阵。
- 原创与许可证声明：本阶段新增 JavaScript 代码与测试均为本仓原创实现，未复制 `Derrors/iphone-control` 任何源码或二进制产物；协议字段对照来源已记录于本规格与工单 #1081。

## 回归验证

### 上游协议字段对齐与安全边界修复（评审提交 `90d5d12fd`）

- 输入范围：符合 `Derrors/iphone-control` `v0.5.2`（`b876d4d4`）`ictl-types` 与 `snapshot.rs` 协议格式的模拟快照（`DeviceInfo { udid, name, product_type, product_version }`、`DisplayGeometry { id, width, height, rotation }`、`links: { [udid]: ['usb' | 'wifi'] }`、`device_profile: 'Missing'`）以及篡改权限的多实例 Unix Socket。
- 性质：`getHealth` 与 `discover` 正确映射 `osVersion`/`model`/`productType`/`transport`，`device_profile: 'Missing'` 不回退陈旧 `persisted.profile_expires`，异常/篡改套接字与 `WdaForward` 走私载荷在 Fail-Closed 边界下被拒绝。
- 属性用例：`plugins/plugins/omnimux-social/src/devices/iphone-control-adapter.test.js`
- 撤回后失败：将 `plugins/plugins/omnimux-social/src/devices/iphone-control-adapter.js` 临时回退至 `6d584a5a` 后运行 `node --test plugins/plugins/omnimux-social/src/devices/iphone-control-adapter.test.js`，退出码 1（5 pass / 3 fail）：`osVersion` 返回 `null`（预期 `'18.2'`），`DeviceProfile: 'Missing'` 误返回陈旧 `profileExpiresAt` `'2026-12-24T12:16:44.000Z'`（预期 `null`），`links` Wi-Fi 设备误报 `'usb'`（预期 `'wifi'`）。
- 恢复后通过：恢复 `90d5d12fd` 后同一命令全部通过（`tests 8, pass 8, fail 0, skipped 0`，退出码 0）。

