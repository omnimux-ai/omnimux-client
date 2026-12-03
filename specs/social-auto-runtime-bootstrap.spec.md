# 社媒运营零手动启动与自动运行环境准备

- **关联工单**：Issue #615
- **所属包**：`plugins/plugins/omnimux-social`

## 问题背景

用户打开「社媒运营」工作台时，即使本机已存在经校验的 `fury-agent`（如 `/Applications/PiBrowse.app` 或历史迁移目录 `$DSH_HOME/omnimux/pibrowse/bin/fury-agent`）与 Chromium Core，系统仍将工作区标为 `未启动` 并展示黄色警告横幅「未安装 fury-agent 内核服务，请安装或复用本机 PiBrowse 运行时」，强迫用户人工依次执行「复用本机 PiBrowse -> 启动服务 -> 下载 Chromium Core」。全新机器上在运行容器前也缺少统一的一键自动准备与实时进度反馈。

## 核心设计

1. **四级只读二进制自动发现（零配置、零数据混合）**：
   - `resolveAgentBinary` 按顺序探测：① 用户 UI 显式配置（失效直接报错不静默回退）-> ② 受管 `$DSH_HOME/omnimux/social/bin/fury-agent` -> ③ 历史迁移 `$DSH_HOME/omnimux/pibrowse/bin/fury-agent` -> ④ 独立 `PiBrowse.app`。
   - `probeCoreInstallation` 按顺序探测：① 显式配置 -> ② 受管 `core.bundle`/`core` -> ③ 历史迁移 `omnimux/pibrowse/data/{core.bundle,core}` -> ④ 系统 `Application Support/{Fury,PiBrowse}/core.bundle`（跨平台支持 Windows/Linux/macOS 对应目录）。
   - 所有可执行文件必须通过 `validateAgentBinaryFile` / `resolveCoreExecutable` 非符号链接、同 UID/root 归属与权限校验；仅只读复用二进制与 Core，`FURY_HOME`、`FURY_SOCKET`、`fury.db` 与容器档案严格隔离在 `$DSH_HOME/omnimux/social/data/`，绝不接触外部应用数据或用户个人浏览器。
2. **工作台打开自动拉起与手动停止尊重（`userStopped`）**：
   - 保持 `apply()` 默认 `autoStartSidecar: false`，不拖慢应用冷启动也不影响无界面测试。
   - 用户打开「社媒运营」页且 `agent.installed && !sidecar.running && !sidecar.userStopped` 时，前端静默触发 `ensure_ready({ autoInstall: false })` 自动启动 Sidecar、转发 `FURY_CORE` 并同步 MCP。
   - 用户在「运行环境」点击手动停止时置 `userStopped = true`（仅停止动作生效，卸载与重启保留 `false`），防止刷新后违背用户意愿反复自启；提供「随应用后台自动启动」（`autoStartSidecar`）开关供持久化后台自启选择。
3. **单飞 `ensure_ready` 一键与按需自举流水线**：
   - `PiBrowseDriver.ensureReady({ autoInstall, requireCore, force })` 采用单飞锁与升级防重，按 `installAgent -> sidecar.start -> mcpBridge.sync -> installCore -> (按需) sidecar.restart` 顺序推进，并向状态与前端暴露 `bootstrap` 阶段、百分比进度与可随时中断的 `cancel_install`。
   - `launchProfile` 遇到 `agent-not-installed` / `core-not-installed` 时（在受支持预编译平台且未手动指定失效路径时），透明调用 `ensureReady({ autoInstall: true, requireCore: true, force: true })` 后自动重试一次，彻底消除手动多步操作。

## 新用户基线

- 在完全未安装过 PiBrowse 的全新机器上，用户打开「社媒运营」可正常浏览、建档社媒账号并做静态防关联检查；页面不弹出阻塞错误，而在顶部与「运行环境」给出清晰的非阻塞「准备运行环境」入口，点击后显示阶段文案、真实百分比进度与「取消」按钮，Mac Gatekeeper 拦截或校验失败时明确提示授权步骤。绝不依赖任何开发机本地路径、隐式通道或默认启动旁路。

## 证伪方式

- `plugins/plugins/omnimux-social/src/engine/runtime-bootstrap.test.js`：验证四级发现优先级、配置失效不回退、符号链接权限拒绝、`FURY_CORE` 透传、`userStopped` 防复启、单飞 `ensureReady` 与按需 `launchProfile` 自动恢复。
- `plugins/plugins/omnimux-social/src/client/runtime-bootstrap.e2e.test.js`：验证打开 `SocialStage` 仅触发一次静默 `ensure_ready` 且无冗余 Toast、全新机器渲染「准备运行环境」及实时进度/取消按钮、`RuntimeEnvTab` 展示来源徽标与 `autoStartSidecar` 开关。
- 隔离真实运行时验收：以临时 `dshHome` 指向本机真实只读 `fury-agent` 与 `core.bundle` 执行 `ensureReady({ autoInstall: false })`，核验 IPC `status` 就绪后完整清理进程，零残留。
