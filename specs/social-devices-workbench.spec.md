# Spec: `omnimux-social` 独立手机设备工作台（Issue #1061）

## 背景与目标

`omnimux-social` 已在 `specs/social-ios-device-integration.spec.md` 落地本地 iOS 真机（USB `iproxy` / Wi-Fi WDA）的底层存储、独占租约、推图辅助发布与 `#857` 权限守卫，但前端入口仍嵌在 `运行环境`（`RuntimeEnvTab.jsx`）的一张列表卡内，缺少独立浏览双视图、多机批量巡检、5 步链路自检与维护态隔离能力，且在 `SocialStage.jsx` 切页时还会被 PiBrowse 浏览器内核提示横幅干扰。

本次将该能力独立为顶栏一级页签 **`手机设备`（`Devices`）**，从 `RuntimeEnvTab.jsx` 迁出旧设备列表，围绕「浏览 / 添加 / 运维 / 投屏」四个高频场景补齐完整工作台，同时保持 HTTP 路由与 `social_devices_manage` 工具双面同源及全部既有安全边界。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：在 `omnimux-social` 顶栏新增一级 Tab `手机设备`，从 `RuntimeEnvTab.jsx` 迁出设备入口并扩展 `devices.json` 可选字段（`group`、`maintenance`、`maintenanceReason`、`batteryLevel`、`lastDiagnosedAt`）、HTTP 路由（`/devices/probe`、`/devices/batch`、`/devices/:id/{diagnose,events,maintenance}`）及 `social_devices_manage` 同源动作（`diagnose`、`events`、`set_maintenance`、`batch_health`）；不可改动既有 `#857 agent_usable=false`、私有局域网 SSRF 守卫、`publish` 独占租约不可抢占及 `createSocialDispatcher` 35 个门面导出键契约。

### 对标 1：viarotel-org/escrcpy

- 来源：viarotel-org/escrcpy
- 固定版本：90b5b94856427b19535ab200131314a8ffc73a04
- 证据引用：https://github.com/viarotel-org/escrcpy/blob/90b5b94856427b19535ab200131314a8ffc73a04/desktop/src/views/device/index.vue
- 证据等级：source-read
- 许可证核验：Apache-2.0（仅吸收页面分层、动态批量条与状态提示思路，未复制任何代码、文案或视觉资产）
- 借鉴点：默认列表保持清爽无常驻大工具栏，仅当勾选至少 1 台设备时滑出批量操作条（`BatchActions`）；硬件详情收入浮层或抽屉；未授权或异常状态就地附带可读提示与备注编辑入口。
- 不采用及原因：不采用 Android 专用逆向网络共享（`gnirehtet`）与多机键鼠同步广播；V1.0 底座为本地 iOS 真机，且多机同步同节奏操作易触发社媒平台关联风控。
- 反面样本或已知限制：其批量能力依赖桌面直连 ADB 设备列表，对需要跨账号绑定与风控隔离的社媒矩阵场景缺少「账号归属」与「出口标识碰撞」视图，必须在本工作台抽屉补齐。

### 对标 2：annayal-consumerxai/prod-FARM-IOS-Core

- 来源：annayal-consumerxai/prod-FARM-IOS-Core
- 固定版本：d0d7e11ea887f980ea6f5a4ef8855babd5aa0dd6
- 证据引用：https://github.com/annayal-consumerxai/prod-FARM-IOS-Core/blob/d0d7e11ea887f980ea6f5a4ef8855babd5aa0dd6/src/devices/wda/diagnostics.ts
- 证据等级：source-read
- 许可证核验：Apache-2.0（仅吸收错误分类结构与超时判定边界，全部诊断文案与实现为本仓原创）
- 借鉴点：将 Xcode、CoreDevice 与 WebDriverAgent 常见阻塞报错归类为 9 项可操作指引（开发者模式、信任电脑配对、开发者描述文件信任、锁屏、许可协议、UDID 注册、签名证书、iOS 平台组件、WDA 产物损坏），并结合超时判定识别端口假死。
- 不采用及原因：不采用 PostgreSQL 数据库存储与内嵌刷屏养号脚本；本仓已具备轻量化原子 `devices.json` 存储与独立风控发布编排器，避免引入重型运行时依赖。
- 反面样本或已知限制：参考仓 Issue #4（https://github.com/annayal-consumerxai/prod-FARM-IOS-Core/issues/4）与 Issue #12 暴露出 WDA 在特定机型或 iOS 版本下会在验证阶段出现端口失联与构建兼容问题，因此必须在 V1.0 将自动重签拉起 WDA 划出范围（P2）并在前端明确给出链路卡点位置。

### 对标 3：AppiumTestDistribution/appium-device-farm

- 来源：AppiumTestDistribution/appium-device-farm
- 固定版本：33dae27cd3265e872640fc41780b731d3d41101c
- 证据引用：https://github.com/AppiumTestDistribution/appium-device-farm/blob/33dae27cd3265e872640fc41780b731d3d41101c/dashboard-frontend/src/pages/Devices.tsx
- 证据等级：source-read
- 许可证核验：Apache-2.0（仅观察面板职责拆分与反面教训，未复制代码或界面资产）
- 借鉴点：设备清单与维护标定（`flagged` 退出可用调度池）职责分离，在表格/卡片视图清晰展示设备归属与标签；同时借鉴企业设备池「主列表轻量 + 详情面板运维」分层。
- 不采用及原因：不采用多节点 Hub/Node Prisma 服务架构，本插件面向单机桌面端宿主运行。
- 反面样本或已知限制：该仓 v12 架构变更与 Issue #2002（https://github.com/AppiumTestDistribution/appium-device-farm/issues/2002）实证，网页端常驻多路实时画面流会与 WDA 自动化请求争抢通道并导致 Node 堆内存异常增长，因此本方案严禁列表页常驻多路 MJPEG 实时流。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
|---|---|---|---|---|
| 方案 A（基于现状最小改动：继续留在运行环境页修补） | 不新增顶栏 Tab，无需迁移既有 `RuntimeEnvTab` 测试断言 | 设备入口深埋且与浏览器内核提示耦合；超过 4 台设备后缺乏筛选、批量巡检、维护隔离与单机排障抽屉，无法支撑社媒日常设备运维 | 当用户仅用手机端而不启浏览器内核时仍持续看到浏览器警告横幅；多机发生 WDA 或配对异常时无法定位具体链路步骤 | 放弃 |
| 方案 B（推荐方案：独立 `手机设备` 工作台 + 四分栏运维抽屉 + 5 步链路自检） | 设备与账号平行成为一级工作区；列表清爽与抽屉深度运维分层；支持维护模式阻断误发与受控并发巡检（并发上限 2） | 需迁移 2 处既有 `RuntimeEnvTab` / `tabEnv` 客户端测试并新增工作台组件与批量接口 | 若实际场景以 Android 物理机为主或单根无源 USB Hub 在并发 2 下仍供电掉线，需分别提前 Android 驱动或降为并发 1 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若在无头浏览器与隔离工作树验收中发现多机并发巡检（并发 2）频繁触发 `devicectl` 超时或 `SocialStage` 窄屏（390px）发生横溢或按钮遮挡且无法通过局部布局修复，则将批量巡检收紧为串行（并发 1）或回退次级视图复杂度；若实际目标用户群主要依赖 Android 真机而非本地 iOS，则提前引入 `AndroidDeviceDriver` 实现。
- 最小实验：先在仓库外构建包含改前/改后切换、亮/暗双主题、卡片/表格视图、四分栏抽屉与添加向导的可交互高保真 HTML 演示，运行 `ui-gate.mjs`（覆盖 `1440x900` 与 `390x844` 亮暗主题）与 `copy-lint.mjs` 验证零阻断项后再修改产品源码。
- 原创与许可证声明：全部新增 Node 与 React 源码均为 OmniMux 原创实现，遵守本仓 AGPL-3.0-or-later 许可；未复制或引入上述 Apache-2.0 参考项目的源码、文案、图标或视觉资产，无需新增第三方 `NOTICE` 条目。

## 假设

- 将设备入口从 `运行环境` 独立为顶栏一级页签 `手机设备`，并在列表页保持零常驻 MJPEG 流、把深度控制与 5 步诊断收进右侧 `DeviceInspectorDrawer`，可以在不增加 WDA 通道争抢和界面噪声的前提下显著提升多机浏览、添加与运维排障效率。
- 通过为设备台账增加向后兼容的 `maintenance` 隔离标识并接入发布预检与账号启动守卫，可有效阻断换卡或故障排查期间被定时队列或 Agent 误操作。

## 证伪方式

- 通过新增单元测试与 E2E 测试（`diagnostics.test.js`、`device-batch-maintenance.test.js`、`devices-workbench.e2e.test.js` 及扩展后的 `device-permission-lease.test.js`）验证：9 类错误映射准确、50 条事件环形脱敏、维护态拒绝 `publish` 抢占且阻断 `preflightDeviceTask` 与 `launch_browser`、`#857 agent_usable=false` 拦截所有新增维护/诊断写动作、批量巡检并发严格不超过 2 且单机超时不阻塞整批。
- 通过 Chromium 运行 `ui-gate.mjs` 与人工查看编译产物实拍截图，验证桌面宽屏、`900px` 窄桌面与 `390x844` 移动端在亮/暗双主题及抽屉/弹窗打开态下零控制台错误、零横向溢出且对比度合规。

## 旧标准变更

- `plugins/plugins/omnimux-social/src/client/ios-device-ui.test.js` :: `renders lease handle and non-suppressed ConfirmModal switch in RuntimeEnvTab delete flow`
  - 原断言：挂载 `RuntimeEnvTab` 查找设备删除按钮并验证带解绑开关的 `ConfirmModal`，断言 `RuntimeEnvTab` 渲染本地设备行。
  - 必须变更的理由：按 Issue #1061 将本地设备列表与删除运维操作整体从 `RuntimeEnvTab` 迁出至独立 `手机设备` 工作台（`DevicesTab` + `DeviceInspectorDrawer`），避免同一管理列表在两个一级页面重复维护。
  - 新期望证据：拆分并迁移至 `removes legacy device card from RuntimeEnvTab while preserving disclosures and renders detach switch in DevicesTab drawer` 保留等价的 `ConfirmModal` 解绑开关交互断言，确认 `RuntimeEnvTab` 不再渲染设备清单且保留原有 2 个 `<details>` 折叠面板；同时完整保留原有 `keeps DeviceScreenModal in snapshot mode when probeDevice reports wdaReady=false` 断言并新增 `safely updates activeApp in DeviceScreenModal when handleLaunchApp succeeds`。
- `plugins/plugins/omnimux-social/src/client/ios-device-flow.e2e.test.js` :: `completes device registration, dual-account lease conflict & switch, login confirm, media push publish, safe detach delete, and renders UI even with sidecar stopped`
  - 原断言：在全链路 E2E 第 6 步点击 `zh.tabEnv`（`运行环境`）断言页面包含 `zh.deviceRuntimeSectionTitle` 与新登记设备名称。
  - 必须变更的理由：设备工作台升级为顶栏独立页签 `zh.tabDevices`（`手机设备`），`运行环境` 页不再承载设备列表。
  - 新期望证据：改为点击 `zh.tabDevices` 验证新登记设备名称在独立工作台正确渲染、云设备占位不在主列表干扰展示，且在 `activeTab === 'devices'` 时不显示浏览器内核停止提示横幅。
- `plugins/plugins/omnimux-social/src/client/analytics-tab.e2e.test.js` :: `renders 5 workspaces with Data Analytics tab, unwraps { ok, dashboard }, and emits zero middot (·)`
  - 原断言：校验 `SocialStage` 顶栏渲染 5 个页签。
  - 必须变更的理由：按 Issue #1061 在 `账号环境` 后新增顶栏一级页签 `手机设备`（`zh.tabDevices`），顶栏页签总数由 5 变为 6。
  - 新期望证据：断言顶栏渲染 6 个 `[role="tab"]` 且明确包含 `dictZh.tabDevices`（`手机设备`），其余数据分析渲染与零中点断言保持不变。

## 回归验证

### Fix 1：修复 `DeviceScreenModal.jsx` 中 `handleLaunchApp` 调用未声明 `setActiveApp` 引发 `ReferenceError`

- 输入范围：`DeviceScreenModal` 打开态且 `wdaReady=true`、`targetPlatform='tiktok'` 时点击 `launchApp` 按钮（`[data-screen-launch-app="true"]`），模拟 `/devices/:id/launch-app` 返回 `{ ok: true, bundleId: 'com.zhiliaoapp.musically' }`。
- 性质：`DeviceScreenModal` 必须声明 `activeApp` / `setActiveApp` React 状态并在启动 App 或探测设备时安全更新前台应用标识，任何场景下不得触发 `setActiveApp is not defined` 或未捕获错误回调。
- 属性用例：`plugins/plugins/omnimux-social/src/client/ios-device-ui.test.js` :: `safely updates activeApp in DeviceScreenModal when handleLaunchApp succeeds`
- 撤回后失败：
  ```text
  node --test --test-name-pattern="safely updates activeApp" src/client/ios-device-ui.test.js
  ✖ safely updates activeApp in DeviceScreenModal when handleLaunchApp succeeds (41.589667ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
  + [ 'setActiveApp is not defined' ]
  - []
  ```
- 恢复后通过：
  ```text
  node --test --test-name-pattern="safely updates activeApp" src/client/ios-device-ui.test.js
  ✔ safely updates activeApp in DeviceScreenModal when handleLaunchApp succeeds (42.8915ms)
  ℹ tests 1 | pass 1 | fail 0
  ```
