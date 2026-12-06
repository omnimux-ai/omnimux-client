# omnimux-social

OmniMux 统一社媒运营插件，覆盖 10 大主流平台（TikTok、X、YouTube、Instagram、Facebook、抖音、小红书、快手、微信视频号、哔哩哔哩），将社媒账号矩阵管理、浏览器交互登录自动导入与自动关窗、以及基于本地 loopback 隔离世界 CDP 的后台发布工作流收敛到同一工作区中。

## 核心设计原则

- **账号为一等实体与登录自动导入**：支持在真实隔离指纹容器内完成登录授权后自动采集平台标识并入库、支持 `forceReauth` 清 Cookie 重登与 `finally` 优雅关窗（`profile.stop`）；修改 `agent_usable` 与 `manualOverride` 永久仅限 UI。
- **10 平台干净隔离 CDP 发布**：内置零 `Runtime.enable` 的本地 loopback CDP 会话层，支持 `background: true` 后台焦点模拟静默发布、非公开可见性发布前强校验、单次提交守卫与 `uncertain` 锁。
- **浏览器账号内本地数据采集与分析（`数据分析` 工作区）**：无需外部云端 API，在隔离浏览器已登录会话内通过 `Network` 响应截获、SSR 解析与 DOM 兜底采集 10 平台已发布作品及粉丝快照，按日落盘提供 KPI、趋势图表、热力图、粉丝演化与 CSV 导出，支持手动同步与发布后自动补采。
- **跨平台驱动抽象（2A）**：通过 `src/engine/driver.js` 隔离平台差异，P0 接入基于 [aronhy/pibrowse](https://github.com/aronhy/pibrowse) `v0.5.5` 的 `PiBrowseDriver`，支持四级只读二进制自动发现（用户显式配置 -> 受管安装目录 -> `$DSH_HOME/omnimux/pibrowse` 历史二进制 -> 本机 PiBrowse/Fury 应用包）、打开工作台自动拉起 Sidecar 与单飞 `ensure_ready` 一键/按需安装。
- **AGPL-3.0-or-later 进程外隔离**：本插件全部 Node / React 代码为 OmniMux 原创实现，与外部 `fury-agent` 及 Chromium 157 内核仅通过本地 IPC / CDP / MCP 交互。
- **安全与合规边界**：严禁打包或再分发 Google Widevine CDM（仅只读探测本机 Chrome CDM）；严禁自动绕过 CAPTCHA / 2FA；所有出口响应与日志经过 `redact.js` 脱敏，破坏性操作与发布提交强制 `confirm: true`。

## 发布记录

`内容发布` 提供全宽 `撰写内容` 与 `发布记录` 子页（左表单右实时 `内容预览` 分栏），按 10 平台适配器真源约束作品类型、可见范围与标题字数，并支持浏览器拖拽或桌面原生文件选择器上传（`POST /omnimux/social/publish/media/upload`）与只读 Byte-Range 媒体预览（`GET /omnimux/social/publish/media/:sha256`）。发布中心和 Agent 通过同一发布记录服务创建草稿；单 Host 进程内，发往同一记录文件的创建、更新和删除按顺序提交，每次提交读取最新记录并原子替换文件。

## 本地开发与验证

```bash
corepack pnpm --dir plugins --filter omnimux-social build
corepack pnpm --dir plugins --filter omnimux-social test
```
