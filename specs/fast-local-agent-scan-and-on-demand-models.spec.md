# 本地 CLI 快速列表发现与按需模型加载

## 背景与实测基线

此前进入「本地 Agent」时，`GET /omnimux/agents` 通过 `scanLocalAgents()` 在单个 `Promise.all` 内串行完成全部已安装 CLI 的版本检测、实时模型目录拉取与 ACP 会话握手，导致所有卡片被最慢项阻塞：

| CLI | 安装/版本 (`tBin`) | 模型目录 (`tModels`) | 鉴权 (`tAuth`) | 单项合计 |
| --- | ---: | ---: | ---: | ---: |
| `codex` | 157 ms | 17,517 ms | 127 ms | 17,801 ms |
| `antigravity` | 1,010 ms | 5,517 ms | 5,241 ms | 11,767 ms |
| `grok` | 157 ms | 2,232 ms | 2,413 ms | 4,803 ms |
| `qwen` | 118 ms | 4,395 ms | 1 ms | 4,514 ms |
| `kimi` | 1,858 ms | 1,910 ms | 1 ms | 3,769 ms |
| `claude` / `cursor` | 36 ms / 12 ms | 0 ms | 0 ms | 36 ms / 12 ms |

整页冷扫描 wall-clock 为 `17,872 ms`，`refresh=false` 再次进入仍为 `13,009 ms`（因 `verifyAccount: true` 跳过 ACP 缓存，且未登录的 `qwen` 仍启动 ACP）。

## 方案与项 3（Codex 模型探测）边界

1. **快速列表发现（`GET /omnimux/agents?models=cached`）**：只返回安装状态、版本、轻量非 ACP 登录态与内存未过期缓存（ACP 展示缓存上限 30 秒，普通模型缓存 5 分钟）；缓存未命中或显式 `refresh=1` 时返回 `modelsSource: 'pending'` 且不启动模型或 ACP 子进程，也不因 `pending` 停用既有 `cliOwned` 路由。
2. **单项按需探测（`GET /omnimux/agents/models?id=<id>[&refresh=1]`）**：复用既有 Host 鉴权与源校验，未知 ID 返回 `400`，并发读取共享同一在途探测，普通点选保留 ACP 5 秒重验边界。
3. **Host 延迟后台预热**：路由挂载后延迟 600ms 执行一次快速扫描，并仅预热已安装的 ACP、已登录、可复用凭据或当前已配置品牌；跳过未安装及已退出且非 ACP 品牌；`dispose()` 时清理定时器并中止在途信号。
4. **项 3 边界核实**：`codex debug models` 耗时 5.6s 且与 `--bundled` 完全一致（被丢弃），直查账号模型接口耗时 11.4s（受网络 RTT 影响）。跳过 CLI 校验或回退读取磁盘缓存会破坏账号隔离与 API-Key 禁外网契约（见 `model-source.test.js`），因此保持 `probeCodexCliModels` 原样不变。

## 验收与回归覆盖

- `plugins/plugins/omnimux/src/agents/local.test.js`：覆盖 `peekDetails`、`scanLocalAgents(..., { modelsMode: 'cached' })`（冷缓存 0 次模型探测并返回 `'pending'`，热缓存直读，`refresh: true` 返回 `'pending'`）及 `scanLocalAgent` 并发合并。
- `plugins/plugins/omnimux/src/agents/http-refresh.test.js`：覆盖 `models=cached` 不触发 ACP `authProbe`、不误停用 `cliOwned` 路由、`/omnimux/agents/models` 参数校验与单行返回、后台预热筛选与 `dispose()` 取消。
- `plugins/plugins/omnimux/src/auth/http-routes.test.js`、`src/host/route-auth-regression.test.js`：补齐 `/omnimux/agents/models` 路由登记与 401/503 鉴权回归。
- `plugins/plugins/omnimux/src/client/agent-live-view.test.js`：覆盖新增 URL helper、`'pending'` 来源映射与 `shouldBackgroundProbeAgent`。
- `plugins/plugins/omnimux/src/client/agent-on-demand-models.e2e.test.js`：真实无头 Chromium（暗色 640px / 亮色 390px）覆盖卡片先出、点选 `Codex CLI` 才发 `/omnimux/agents/models?id=codex`、加载中不闪现不可用提示且保持主按钮可点、失败后收敛至可恢复态。

## 旧标准变更

- `plugins/plugins/omnimux/src/auth/http-routes.test.js` :: `apply mounts auth routes when webServer arrives through inject`
  - 原断言：精确路由集合断言包含 `exact:/omnimux/agents` 与既有子路由，不含 `/omnimux/agents/models`。
  - 变更理由：本次新增单项按需模型探测路由 `GET /omnimux/agents/models`，必须纳入同一 `auth: 'required'` 路由挂载清单并由 `route-auth-regression.test.js` 验证 401/503 鉴权。
  - 新期望证据：精确路由列表新增 `exact:/omnimux/agents/models`，且 `src/auth/http-routes.test.js` 与 `src/host/route-auth-regression.test.js` 全量通过。
- `plugins/plugins/omnimux/src/client/NativeRuntimeSetup.behavior.test.mjs` :: `Settings AgentPanel hides the install-count status pill and updates Codex models after rescan`
  - 原断言：点击「扫描」后断言发出 `/omnimux/agents?refresh=1`。
  - 变更理由：`AgentPanel` 列表扫描切换为快速列表发现接口 `agentFastScanUrl(true)`（`/omnimux/agents?models=cached&refresh=1`），避免全量扫描阻塞卡片刷新。
  - 新期望证据：断言发出 `/omnimux/agents?models=cached&refresh=1`，且 `NativeRuntimeSetup.behavior.test.mjs` 全部通过。
- `plugins/plugins/omnimux/src/client/NativeRuntimeSetup.behavior.test.mjs` :: `agent scans, selects and tests an installed agent before writing runtimeMode`
  - 原断言：点击「扫描」后断言发出 `/omnimux/agents?refresh=1`。
  - 变更理由：同上，UI 列表显式重扫统一使用 `/omnimux/agents?models=cached&refresh=1`。
  - 新期望证据：断言发出 `/omnimux/agents?models=cached&refresh=1`，且后续选择与 `runtimeMode` 写入断言保持不变并通过。
- `plugins/plugins/omnimux/src/client/NativeRuntimeSetup.behavior.test.mjs` :: `initial scan failure renders recoverable alert instead of empty state and recovers on retry`
  - 原断言：点击失败态「重试」后断言发出 `/omnimux/agents?refresh=1`。
  - 变更理由：同上，首屏失败重试统一走快速列表重扫 URL `/omnimux/agents?models=cached&refresh=1`。
  - 新期望证据：断言发出 `/omnimux/agents?models=cached&refresh=1`，且告警清除与列表恢复断言保持不变并通过。
- `plugins/plugins/omnimux/src/client/agent-live-view.test.js` :: `maps only the two Host-declared provenances`
  - 原断言：用例名限定仅两种 Host 声明来源（`live`、`unavailable`）。
  - 变更理由：快速列表缓存未命中时 Host 新增合法来源 `'pending'`，需显式映射 `'pending'` 同时继续拒绝未知/伪造值（如 `'preset'`）。
  - 新期望证据：重命名为 `maps only Host-declared provenances`，断言 `live` / `pending` / `unavailable` 精确映射，其余返回 `''`，并由 `agent-live-view.test.js` 全量通过。
