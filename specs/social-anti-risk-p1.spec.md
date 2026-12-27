# 社媒运营插件防风控模块 P1 升级规格

关联工单：#1250

## 假设

1. 基于宿主系统优先过滤、最少复用层级加硬件组合二次打散及权重随机抽样，可以在不制造跨系统篡改高危信号的前提下提升矩阵账号的画像多样性，并在画像过于集中时给出可操作预警。
2. 将 PiBrowse 原生无启动干跑 `profile.preview` 与受控的 `MachineOverrides` 白名单校验、防检测陷阱提示相结合，可在创建或修改环境前拦截跨系统 GPU、非整数物理像素、Windows 16GB 内存等异常组合，同时默认保持桌面真实屏幕。
3. 为无凭据 `proxies.sniff` 协议嗅探补齐 SSRF/DNS 预检（仅 UI 显式勾选才允许探测 `>= 1024` 本机回环代理端口），并在 `check_proxy` 返回错协议建议，可以减少 HTTP/SOCKS5 误填且避免成为内网端口探测跳板。
4. 在 `omnimux-social` 接入 PiBrowse `warm.*` 与 `farm.*` 时叠加严格公网 HTTP(S) 校验、单次并发上限（最多 6）、账号防关联与风控熔断拦截、按代理/环境 IANA 时区自动填入目标时区，并在发布预检落实养号冷启动发帖锁，可在不引入无头模式污染的前提下安全执行预热与多日排程。
5. 顺带关闭 P0 评审留下的 3 项非阻断跟进（英文高危点击词排除、Agent 重复加锁幂等处理、启动环境时读取账号账本失败即阻断）以及 MCP `fury_warm_up`/`fury_farm_plan` URL 安全校验，可以进一步收紧纵深防护。

## 证伪方式

1. `persona-picker.test.js`：验证宿主系统过滤、最少复用层级与 `(gpu|screen)` 二次打散、权重分布、池耗尽回退以及集中度告警（`totalProfiles >= 3` 且单画像占比 >= 75% 或仅 1 种画像）。
2. `profile-overrides-guard.test.js`：验证白名单拒绝未知字段、非法核心数/内存/DPR/非整数物理像素、跨系统 GPU 替换与非法 `netinfo` 步长，并验证 `cross_os_persona`、`high_device_memory`、`spoofed_desktop_screen`、`canvas_noise_masking` 预警等级。
3. `anti-risk-p1.test.js`：验证 `profile.preview` 干跑与存量环境合并、`proxies.sniff` SSRF 全量拦截（`169.254.169.254`、`10.0.0.1`、`100.64.0.1`、DNS 重绑定到 `127.0.0.1`、Agent 禁止本机回环、UI 禁特权端口与未勾选禁止回环、UI 显式勾选 `127.0.0.1:7890` 允许）、`warm.*`/`farm.*` 禁 `file://`/`chrome://`/`javascript:` 与私网 DNS、并发 <= 6、必带 `confirm: true`、防关联与受限账号阻断、冷启动发帖锁（阻断发布预检、暂停或 UI 显式覆盖后放行）、MCP `fury_warm_up`/`fury_farm_plan` URL 拦截，以及 3 项 P0 跟进修复。
4. `anti-risk-ui.test.js` 与 `scan-ui-gates.mjs`：验证零裸 `<button>`、零中点符号、中英文键值完全对齐、打包与静态门禁通过，并在独立浏览器任务空间核验亮暗双主题与 390px 窄屏无横向溢出。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：security
- 决策边界：在维持 AGPL-3.0-or-later 进程外隔离、不引入定制 Chromium C++ 补丁、不破坏既有 `BrowserEngineDriver` 契约与 `agent_usable` 仅限 UI 红线的前提下，将 Moltskin-Browser 与 PiBrowse 的高收益工程实践以 OmniMux 原创 Node/React 代码落地到 `omnimux-social`。

### 对标 1：Moltskin-Browser（MIT）

- 来源：yushui2022/Moltskin-Browser
- 固定版本：v1.0.19 / 98842a74ec2faca34d5ad3ea0d0c157c02f491d8
- 证据引用：https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/chromium_presets.py 与 https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/proxy_checker.py 与 https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/social_ops/playbooks.py 与 https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/social_ops/calendar.py
- 证据等级：source-read
- 许可证核验：MIT 许可，仅吸收架构思路与分布设计，全部代码与文案均为 OmniMux 原创实现，未复制第三方代码、图标或素材。
- 借鉴点：最少复用层级加硬件组合二次打散的无放回多样性思路；按预设拦截明显不兼容参数；基于 IP/DNS 的 SSRF 校验思路；多日养号冷启动发帖锁（`post_lock`）与异常熔断暂停思路。
- 不采用及原因：不采用其无头临时窗口预热（`temporary_headless=True` 会污染 Cookie 指纹特征）；不采用未来虚拟 OS 版本（如未发布主版本或不存在芯片）；不采用固定步长机械滚屏；不采用线性加减伪信任分；不采用跨系统桌面随机画像。
- 反面样本或已知限制：上游预热 URL 仅校验协议未校验私网 IP，且批量预热线程缺少取消令牌；本方案改用公网 DNS 预检与 PiBrowse 原生可取消 `warm.stop`。

### 对标 2：PiBrowse（AGPL-3.0-or-later）

- 来源：aronhy/pibrowse
- 固定版本：本地源码核验 v0.5.4 / 7d00e31f94f2c8ed6e8fa3c3aaec98c6ec6fd994（插件固定外部发布包 v0.5.5 / c72bc3654e7c70d6d5b654c30ee105e99cd60cba）
- 证据引用：https://github.com/aronhy/pibrowse （现有 IPC 契约见 `plugins/plugins/omnimux-social/src/constants.js` 与 `src/engine/pibrowse-driver.js`）
- 证据等级：source-read
- 许可证核验：AGPL-3.0-or-later，仅通过进程外本地 IPC/MCP 协作，未复制任何上游源码。
- 借鉴点：复用宿主系统画像优先策略（避免跨系统 0.99 篡改高分）；复用纯内存干跑 `profile.preview`、`MachineOverrides` 9 字段契约（桌面默认真实屏幕、Windows 默认 `memory_gb <= 8`）、双套接字无凭据 `.invalid` 探测 `proxies.sniff`、`check_proxy` 错协议建议 `suggested_kind`，以及 `warm.*` / `farm.*` 原子落盘与按画像 IANA 时区调度（不补跑过期天）。
- 不采用及原因：不把 `proxies.sniff` 无过滤直连能力暴露给 HTTP/Agent；不放行 `warm.start` 非 HTTP(S) 协议或无上限并发。
- 反面样本或已知限制：`proxies.sniff` 本身无私网过滤（本方案在调用前强制实施 SSRF/DNS 校验，且仅 UI 显式勾选才允许 `>= 1024` 本机回环端口）；`warm.start` 依赖外部进程内 `normalise()`，未校验 `file://` 等协议（本方案在调用前及 MCP 前置双重强制校验 `http://`/`https://` 与公网 DNS）；`warm.status` 任务状态仅在外部 Sidecar 内存中（重启会丢失，而 `farm.*` 持久化于磁盘）。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（仅补画像推荐与文档，不接 `profile.preview`/`proxies.sniff`/`warm.*`/`farm.*`） | 改动小、风险低 | 无法在保存前干跑校验指纹，无法自动探测代理协议，仍缺少浏览器养号与冷启动锁 | 用户配错代理协议或跨系统参数只能靠启动后踩坑发现 | 放弃 |
| 方案 B（推荐方案：全部 4 项 P1 + 3 项 P0 跟进 + 纵深 SSRF/权限/冷启动锁） | 打通建号画像选型、参数预演、代理识别、预热排程与发帖锁完整防风控链路，并保留现有 `BrowserEngineDriver` 兼容 | 涉及驱动、动作、路由、MCP 守卫与两处 UI 面板增量改动 | 外部 `fury-agent` 若离线或不支持某旧子命令需优雅降级提示；DNS 重绑定最终固定拨号仍依赖上游 Sidecar 支持 | 采用 |
| 方案 C（在插件内自建第二套定时养号调度器并修改 `REQUIRED_DRIVER_METHODS`） | 不依赖 `farm.*` 协议 | 与现有 PiBrowse 进程外排程重复建设，并会破坏所有既有 mock 驱动测试 | 两个调度器同时拉起同一环境造成锁冲突 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若出现以下任一情况，则当前设计或实现须修正：① 非 UI 勾选即可嗅探 `127.0.0.1` 或私网地址；② `warm_start` / `farm_create` 或 MCP 工具可向 `file://`、`chrome://`、私网 IP 发起预热；③ `profile.preview` 允许未知字段或跨系统 GPU 替换；④ 活跃养号排程期间普通发布预检仍未触发 `cold_start_farm_lock` 阻断；⑤ 既有 `BrowserEngineDriver` 外部 mock 驱动因新增必选方法失效。
- 最小实验：先在独立浏览器任务空间核验高保真 HTML 演示（亮暗双主题与 390px 窄屏），再落地源码与单测、运行 `scan-ui-gates.mjs`、`build:all`、`test:agent-tools` 与 `prepush:check`。
- 原创与许可证声明：全部新增代码与文案为 OmniMux 原创实现；未复制第三方代码、文案、图标或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-social/src/engine/pibrowse-driver-modules.test.js` :: `preserves exact 3 module exports, identity re-exports, and all 54 driver keys`
  - 原断言：`EXPECTED_DRIVER_KEYS` 固定为 54 个方法键名。
  - 变更理由：P1 为 `PiBrowseDriver` 新增 11 个可选扩展方法（`clearWarmup`、`createFarm`、`deleteFarm`、`getWarmDefaults`、`getWarmStatus`、`listFarms`、`pauseFarm`、`previewProfile`、`sniffProxy`、`startWarmup`、`stopWarmup`），且未修改 `REQUIRED_DRIVER_METHODS` 保持外部驱动向后兼容。
  - 新期望证据：更新 `EXPECTED_DRIVER_KEYS` 为完整 65 个排序键名，`pibrowse-driver-modules.test.js` 与 `omnimux-social` 全量单测通过。
