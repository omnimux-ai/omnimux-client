# 社媒运营插件防风控模块 P0 升级规格

关联工单：#1246

## 假设

1. 修复发布预检对一致性校验的参数错配、补齐 `profile.languages` 读取、修正本地 GeoIP 路径拼接并支持改绑代理时显式清空固化的本机时区语言后，现有同平台共享出口拦截与跟随出口对齐能力能够真实生效。
2. 在零外网附加请求的纯本地 ASN/ISP 纯净度分级（移动、住宅、住宅宽带、机房、未知）与代理测活同出口查重报告基础上，叠加「按账号可选开启」的出口 IP 漂移锁，可以在不误拦轮换型动态住宅代理的前提下阻止高价值账号在出口漂移或同平台撞出口时启动或发布。
3. 在代理 `rotate_url` 与带协议 `checker_url` 上复用共享 SSRF 守卫、在原始 MCP `fury_open_url` / `fury_click` / `fury_type` 前置 URL 沙箱与发布语义确认门禁，并同步封禁 `Debugger.enable` / `Console.enable` 与升级输入拟人分片后，可显著缩小自动化指纹暴露与越权操作风险。

## 证伪方式

1. 对 4 处缺陷逐项保留撤回核心修复即失败、恢复修复即通过的回归用例：
   - 撤回 `preflight-inject.js` 参数与 `checks` 消息修复时，发布预检无法拦截同平台共享出口（或抛出 `TypeError`）；
   - 撤回 `consistency.js` 对 `profile.languages` 数组的读取时，PiBrowse 语言与出口国家不匹配测试返回 `skip` 而非 `warn`；
   - 撤回 `pibrowse-resources.js` 裸路径修复时，`checker_url` 再次包含 `https://ipinfo.io/json|` 前缀；
   - 撤回 `account-actions.js` 与 `pibrowse-payloads.js` 的 `alignToProxy` 支持时，改绑海外代理后已固化本机时区语言无法清空为 `null`。
2. 对 `ip-purity.js`、`proxy-url-guard.js`、`permission.js`（MCP URL 沙箱与发布语义拦截、草稿/预览放行）、`cdp-session.js`（封禁 `Debugger.enable`/`Console.enable`）、`cdp-humanize.js`（物理回车、美式标点按键映射、字素簇安全分片）及 `set_exit_ip_lock` UI-Only 解锁边界编写确定性单测并接入插件测试套件。
3. 前端演示与界面变更通过 `scan-ui-gates.mjs`（0 严重违规）、`anti-risk-ui.test.js` 打包与零中点校验，并在独立浏览器任务空间核验亮暗双主题与 390px 窄屏无横向溢出。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：security
- 决策边界：在不引入定制 Chromium C++ 补丁、不破坏既有动态代理使用体验、不突破 AGPL-3.0 进程外隔离和 `agent_usable` 仅限 UI 修改红线的前提下，修复 `omnimux-social` 4 处防风控缺陷，落地防关联铁闸、按账号可选出口 IP 漂移锁、IP 纯净度与撞出口提示、代理轮换 SSRF 防护、MCP 发布语义门禁与 CDP 隐匿拟人加固。

### 对标 1：Moltskin-Browser（MIT）

- 来源：yushui2022/Moltskin-Browser
- 固定版本：v1.0.19 / 98842a74ec2faca34d5ad3ea0d0c157c02f491d8
- 证据引用：https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/ecommerce_ops/store_guard.py 与 https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/proxy_checker.py 与 https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/humanize.py 与 https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/agent_tools/gates.py 与 https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/cdp.py
- 证据等级：source-read
- 许可证核验：MIT 许可，仅吸收架构与工程实践思路，所有实现均为 OmniMux 原创 Node/React 代码，未复制第三方代码、文案、图标或视觉资产。
- 借鉴点：5 项防关联预检与绑定基准出口 IP 漂移锁思路；带内 ASN/ISP 纯净度分级（零额外联网）；测活时返回出口 IP 复用报告；`Runtime.enable` / `Debugger.enable` / `Console.enable` 一并封禁；长文本字素簇安全分片、物理回车与美式键盘映射；原始浏览器工具的 URL 沙箱与发布/草稿语义区分。
- 不采用及原因：不采用上游 10 个 Chromium C++ 内核补丁与 V8 补丁（维护成本高且已有独立内核）；不采用 Python FastAPI 进程内运行时与本地桥接服务；不通过命令行参数传指纹与密钥；不采用无头模式养号；不默认强制开启 Canvas/Audio 加噪。
- 反面样本或已知限制：上游通过 CLI `argv` 传递指纹配置容易被本机进程读取；其 Cookie 机器人采用 `temporary_headless=True` 易产生环境特征差异；其 `refresh_url` 校验后未固定解析 IP 且开启 `trust_env=True`，存在 DNS 重绑定 TOCTOU 风险（本方案改用共享 `resolvePublicHost` 严控标准端口并禁用合成代理 IP）。

### 对标 2：PiBrowse（AGPL-3.0-or-later）

- 来源：aronhy/pibrowse
- 固定版本：v0.5.5 / c72bc3654e7c70d6d5b654c30ee105e99cd60cba
- 证据引用：https://github.com/aronhy/pibrowse （现有进程外 Sidecar 契约见 `plugins/plugins/omnimux-social/src/constants.js` 与 `src/engine/pibrowse-resources.js`）
- 证据等级：source-read
- 许可证核验：AGPL-3.0-or-later，仅作为外部进程通过 IPC/MCP 协作，未复制任何上游源码。
- 借鉴点：复用其通过继承文件描述符传递配置、默认跟随出口自动对齐时区语言（`timezone: null` / `languages: null`）、本地 `.mmdb` 地理库裸路径协议以及原生 WebRTC 非代理 UDP 禁用机制。
- 不采用及原因：不直接使用其自带的中心点直击 `fury_click` / `fury_type` 执行高风险发布；不默认选择跨系统画像（容易触发反欺诈高危判定）。
- 反面样本或已知限制：PiBrowse 的 `proxies.rotate` 通道允许拨打任意地址且默认未做 SSRF 阻断，因此插件侧在保存与调用轮换/探测前主动完成 SSRF 语法及 DNS 解析校验（注：由于进程外 Sidecar 自行发起拨号与重定向且不接收客户端固定 IP，DNS 重绑定 TOCTOU 窗口仍依赖上游 Sidecar 后续支持固定 IP 连接才能彻底消除）；其跨系统画像在主流检测工具上易触发 tampering 高分，故本方案对画像与宿主系统不一致给出显式预警。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅修 4 处缺陷） | 改动面最小，快速恢复现有撞出口与语言检查 | 缺少机房 IP 纯净度预警、绑代理前查重、出口 IP 漂移锁、代理轮换 SSRF 防护与 MCP 发布语义闸门 | 高价值账号静态 IP 悄悄漂移或轮换地址误指内网时无任何防护；总览页无法集中看到撞出口集群 | 放弃 |
| 方案 B（推荐方案：修复 4 缺陷 + 防关联铁闸与按账号可选出口锁 + 安全与隐匿加固） | 一次打通建号、配代理、启动、发布与 AI 工具全链路事前防护，且不误拦动态住宅代理 | 涉及后端多模块与防风控页面增量改动，需严格测试兼容性与 UI 门禁 | 轮换型动态代理若手动误开漂移锁会频繁拦截，需在弹窗提供清晰确认解锁入口 | 采用 |
| 方案 C（全局默认强锁所有账号首次 IP + 强开 Canvas/Audio 加噪） | 表面风控参数最严 | 轮换型动态代理账号大量误拦；默认强加噪反拉高反欺诈异常分 | 同城市动态住宅出口每次正常续期即触发阻断，严重降低可用性 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若出现以下任一结果，说明当前设计或实现有误须修正或回退：① 动态代理账号未开启漂移锁却因 IP 变化被误拦；② 同平台共享出口在启动或发布预检未被拦截；③ 原始 MCP 工具仍能直接点击「发布」或打开本机内网地址；④ 存量 `login-chain-fixes.test.js` 等测试发生回归破坏。
- 最小实验：先在独立浏览器任务空间验证高保真 HTML 演示（亮暗双主题与 390px 窄屏），再落地代码并执行 4 处缺陷撤回/恢复对比验证及插件全量测试与 19 项推前门禁。
- 原创与许可证声明：全部代码与 UI 文案为 OmniMux 原创实现；未复制第三方代码、文案、图标或视觉资产。

## 回归验证

- 关联测试文件：`plugins/plugins/omnimux-social/src/risk/anti-risk-p0.test.js`
- Bug #1（发布预检 `preflight-inject.js` 参数错配与 `warnings` 崩溃）：撤回后执行 `node --test plugins/plugins/omnimux-social/src/risk/anti-risk-p0.test.js` 退出码 `1`（失败：`Bug #1: publish preflight ACTUALLY blocks same-platform shared exit IP without crashing on missing warnings`）；恢复后退出码 `0`。
- Bug #2（`consistency.js` 漏读 PiBrowse `profile.languages` 数组）：撤回后同命令退出码 `1`（失败：`Bug #2: reads PiBrowse profile.languages array, covers expanded countries, and treats null as auto-follow pass`）；恢复后退出码 `0`。
- Bug #3（`pibrowse-resources.js` 本地 GeoIP 路径误拼 `https://ipinfo.io/json|` 前缀）：撤回后同命令退出码 `1`（失败：`Bug #3 & rotate_url SSRF: sends bare geoipPath without ipinfo prefix and blocks private rotate DNS`）；恢复后退出码 `0`。
- Bug #4（`account-actions.js` 改绑代理时未传递 `alignToProxy: true` 清空固化本机时区语言）：撤回后同命令退出码 `1`（失败：`Bug #4, Exit IP Drift Lock, UI-only unlock, launch iron gate, and matrix collision clusters`）；恢复后退出码 `0`。

## 旧标准变更

- `plugins/plugins/omnimux-social/src/dispatcher-modules.test.js` :: `extractNetworkProbeInfo normalizes wrapped and direct probe payloads`
  - 原断言：仅校验 `{ ok, exitIp, exitCountry, latencyMs, error }` 5 个字段。
  - 变更理由：代理/网络探测归一化结果新增 `exitOrg`、`exitTimezone` 与零联网 `ipPurity` 字段，以支撑防风控纯净度展示与告警。
  - 新期望证据：`dispatcher-modules.test.js` 严格深等断言包含全部 8 个字段（`ok: false` 时 `ipPurity` 为 `null`），`omnimux-social` 测试 405/405 通过。
- `plugins/plugins/omnimux-social/src/engine/cdp-network-capture.test.js` :: `captures matching JSON/base64 responses, ignores unmatched URLs/oversize bodies, and never enables Runtime`
  - 原断言：`scrollEvents.length === 2`（原 `scrollWindow` 发出 2 次机械单帧 `mouseWheel`）。
  - 变更理由：`scrollWindow` 已升级为复用 `scrollHuman` 惯性分帧滚动以降低自动化特征暴露。
  - 新期望证据：断言 `scrollEvents.length >= 2` 且 `deltaY` 总和精确等于 `1000`（2 × 500），`omnimux-social` 测试 405/405 通过。
- `plugins/plugins/omnimux-social/src/publish/orchestrator.test.js` :: `preserves already published sibling tasks on record-level preflight (B3) and recovers from pre-click readPage throw without stranding submitting (B4)`
  - 原断言夹具：让 `@done_acc` 与 `@pend_acc` 两个同平台 TikTok 账号共用 `prof_tt`/`px_us`。
  - 变更理由：修复 Bug #1 后，同平台共享同一代理或环境会在发布预检被防关联铁闸正确阻断。
  - 新期望证据：为 `@pend_acc` 配置独立 `prof_tt_2`/`px_us_2`，继续完整验证保留已发布兄弟任务状态，`omnimux-social` 测试 405/405 通过。
- `plugins/plugins/omnimux-social/src/publish/async-publish-queue.test.js` :: `keeps queued status across preflight->openCdpPage gap, blocks active preflight/inject, enforces atomic confirmPublish/publishNow claim, and falls back when bringToFront fails`
  - 原断言夹具：让 `@atomic_1` 与 `@atomic_2` 两个同平台 TikTok 账号共用 `prof_1`。
  - 变更理由：同上，修复 Bug #1 后同平台共享出口会在预检被拦截。
  - 新期望证据：为 `@atomic_2` 配置独立 `prof_2`/`px_2`，继续完整验证排队状态保持与原子抢占，`omnimux-social` 测试 405/405 通过。
