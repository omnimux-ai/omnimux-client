# G1: omnimux-bots 与 omnimux-browser 纳入自动化工具校验与 Layer 5 度量

## 目标与范围

补齐 `GOALS.md` 中 `G1` 的自动化度量缺口，将此前在 `agent-tools-suite` 动态加载阶段失败的 `omnimux-bots`（33 项工具、6 个提示词段）与 `omnimux-browser`（27 项工具、1 个提示词段）纳入 Layer 1 至 Layer 5 的统一动态校验与预算棘轮，实现全部 15 个工作区插件动态装载、0 静态存根与 0 未纳入度量告警。

变更范围限定为：

- `plugins/plugins/omnimux-bots/src/host/tool-admission.js`：在 `tools.include(source)` 传入的作用域工具源上挂载不可枚举只读 Symbol 元数据 `Symbol.for('omnimux.toolSource.definitions')`，保持 `get`/`getAll` 对未授权调用方的 fail-closed 准入语义不变。
- `plugins/scripts/agent-tools-suite/mock-context.mjs`：支持 `tools.include()` 与 `tools.getAll()`（含 disposer 回收），补齐 `agent.id`，并为异步 disposer 挂载拒绝日志处理。
- `plugins/scripts/agent-tools-suite/loader.mjs`：新增隔离的 `mountBotsFixture` 与 `mountBrowserFixture`（使用 Node 内置 `globalThis.WebSocket` 握手，产物缺失时显式返回 `loadError`）。
- `plugins/scripts/agent-tools-suite/security-guard.mjs`：支持解析 JSON 字符串格式的确认拒止回执，并透传 `_securitySessionId` / `options.sessionId`。
- `plugins/scripts/agent-tools-suite/budget-baseline.json`、`plugins/scripts/test-agent-tools.test.mjs`、`plugins/scripts/agent-tools-suite/security-guard.test.mjs` 与 `GOALS.md`。

## 回归验证

- **输入范围**：覆盖工作区全部 15 个插件（重点新增 `omnimux-bots` 的 33 项动态工具与 6 段提示词、`omnimux-browser` 的 27 项动态工具与 1 段提示词）；`security-guard` 覆盖对象与 JSON 字符串格式的 `confirm: false` 与省略 `confirm` 拒止回执、非确认拒止错误以及作用域会话 ID 透传；`omnimux-browser` 缺失构建产物时按 `入口产物不存在` fail-closed 报错。
- **不变量**：
  - `surfaces.plugins` 无 `loadError`，`measuredPlugins` 长度 15，`staticTools === 0`。
  - `omnimux-bots` 作用域工具源的 `getAll(undefined)` 仍返回空数组，未授权非 Bot 会话调用 `omnimux_bot_group_delete` 仍被拒绝。
  - `omni-agent` 冷启动提示词总字符不超过 12000，且 `omnimux-bots` 与 `omnimux-browser` 冷启动增量均为 0。
  - Layer 1 静态契约、Layer 2 隔离执行、Layer 3 离线路由冒烟、Layer 4 确认守卫全部 100% 通过。
- **撤回与恢复**：`mock-context.mjs` 的 `tools.include()` 返回幂等 disposer，调用后工具从 `get`/`has`/`list`/`getAll` 中移除；`mountBrowserFixture` 通过 `ctx.effect` 注册清理函数并在启动或握手失败路径主动关闭 WebSocket 与回环 HTTP 服务，避免句柄泄漏。
- **兄弟路径排查**：核对全部 15 个插件与 `ctx.tools.include` / `ctx.get('systemPrompt')` 的所有调用方，确认仅有 `omnimux-bots` 通过 `registerBotTool` 使用 `tools.include`，`omnimux-browser` 与 `omnimux-inspiration` 直接通过 `ctx.get('systemPrompt')` 读取提示词服务（`omnimux-bots` 的 `agent-scopes.js:64` 仅在全局 `systemPrompt` 缺失时回退读取 `agent.ctx.get('systemPrompt')`）；无其他插件处于未度量状态。

## 免调研声明

本变更仅完善内部自动化测试套件夹具、只读不可枚举 Symbol 元数据与预算基线，不修改任何面向用户的功能交互、公共协议契约、依赖包或上游 `app/deepseek-harness/` 目录，且不放宽任何运行时权限或确认守卫，故豁免外部开源对标调研。
