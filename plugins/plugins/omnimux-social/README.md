# omnimux-social

OmniMux 统一社媒运营插件，将社媒账号矩阵管理与隔离指纹浏览器底座收敛到同一工作区中，通过 `BrowserEngineDriver` 抽象接入进程外 `fury-agent` Sidecar（`0600` 本地 Socket）与受管 stdio MCP，面向矩阵运营提供一等实体 `SocialAccount`、代理出口一致性预检、代理池与加密团队协同能力。

## 核心设计原则

- **账号为一等实体**：从社媒账号视角统一管理平台、Handle、分组、养号阶段、Agent 授权边界、登录态与绑定的隔离浏览器环境；修改 `agent_usable` 永久仅限 UI，拒绝 Agent 自提权。
- **跨平台驱动抽象（2A）**：通过 `src/engine/driver.js` 隔离平台差异，P0 接入基于 [aronhy/pibrowse](https://github.com/aronhy/pibrowse) `v0.5.5` 的 `PiBrowseDriver`（`darwin-arm64` 提供校验预编译资产，其余平台明确提示并支持手动配置本地路径）。
- **AGPL-3.0-or-later 进程外隔离**：本插件全部 Node / React 代码为 OmniMux 原创实现，与外部 `fury-agent` 及 Chromium 157 内核仅通过本地 IPC / MCP 进程间通信交互。
- **安全与合规边界**：严禁打包或再分发 Google Widevine CDM（仅只读探测本机 Chrome CDM）；严禁自动绕过 CAPTCHA / 2FA；所有出口响应与日志经过 `redact.js` 脱敏，破坏性操作强制 `confirm: true`。

## 本地开发与验证

```bash
corepack pnpm --dir plugins --filter omnimux-social build
corepack pnpm --dir plugins --filter omnimux-social test
```
