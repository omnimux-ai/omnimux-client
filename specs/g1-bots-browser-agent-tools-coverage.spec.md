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

### 浏览器离线探针令牌动态生成与夹具收尾

- 输入范围：`mountBrowserFixture` 在隔离测试环境中启动回环 HTTP 服务并建立 WebSocket 握手，同时覆盖 `auto-qa-gate.mjs` 凭据扫描与 `omnimux-browser` 全部 27 项工具的 Layer 1 至 Layer 5 执行。
- 性质：每次挂载均以 `randomBytes(24).toString('hex')` 生成一次性临时令牌（不硬编码凭据字面量），维持 `promptChars > 0` 在线态（异常帧 `try/catch`、握手早断监听与 `closeAllConnections` 由代码审阅核实，`test-agent-tools.test.mjs` 断言正常在线路径且 `auto-qa-gate.mjs` 扫描凭据字面量）。
- 属性用例：`plugins/scripts/test-agent-tools.test.mjs`
- 撤回后失败：在内存暂存并临时改回固定探针令牌字面量后运行 `node plugins/scripts/auto-qa-gate.mjs plugins --diff --base origin/main --json`，退出码为 1，`dimensions.security.errors` 精确报告 `loader.mjs` 命中「检测到疑似硬编码敏感凭据。」。
- 恢复后通过：恢复 `randomBytes(24).toString('hex')` 实现后重跑同一门禁命令退出码为 0（`pass: true`，扫描 6 个文件 0 错误）；重跑 `node --test plugins/scripts/test-agent-tools.test.mjs plugins/scripts/agent-tools-suite/security-guard.test.mjs` 26/26 通过。

### JSON 字符串确认拒止与作用域会话 ID 校验

- 输入范围：`testToolSecurity` 接收 `confirmPolicy: 'required'` 的破坏性工具，分别传入 JSON 字符串形式的 `confirmation-required` 拒止回执、非确认类错误回执、`{ ok: true }`、畸形 JSON 字符串，以及携带 `_securitySessionId` / `options.sessionId` 的工具样本。
- 性质：仅当对象或可解析 JSON 对象满足 `ok === false` 且 `error`/`message` 命中 `confirm` 时放行确认守卫校验；畸形 JSON（`SyntaxError`）按未拒绝判失败（非 `SyntaxError` 异常重抛由代码审阅核实）；作用域会话 ID 完整透传至探测上下文的 `agent.id` 与 `agent.session.id`。
- 属性用例：`plugins/scripts/agent-tools-suite/security-guard.test.mjs`
- 撤回后失败：在内存暂存并临时屏蔽 `isConfirmRefusalResult` 的字符串解析分支后运行 `node --test plugins/scripts/agent-tools-suite/security-guard.test.mjs`，退出码为 1，4 通过 1 失败，`accepts JSON-string confirmation refusals and rejects non-confirm JSON strings` 报 `AssertionError: Expected values to be strictly equal: actual: false, expected: true`。
- 恢复后通过：恢复原文件后重跑同一命令，退出码为 0，5/5 通过。

## 不变量与兄弟路径排查

- `surfaces.plugins` 无 `loadError`，`measuredPlugins` 长度 15，`staticTools === 0`。
- `omnimux-bots` 作用域工具源的 `getAll(undefined)` 仍返回空数组，未授权非 Bot 会话调用 `omnimux_bot_group_delete` 仍被拒绝。
- `omni-agent` 冷启动提示词总字符不超过 12000，且 `omnimux-bots` 与 `omnimux-browser` 冷启动增量均为 0。
- `mock-context.mjs` 的 `tools.include()` 返回幂等 disposer，调用后工具从 `get`/`has`/`list`/`getAll` 中移除；`mountBrowserFixture` 通过 `ctx.effect` 注册清理函数并在失败路径主动关闭 WebSocket 与回环 HTTP 服务。
- 核对全部 15 个插件与 `ctx.tools.include` / `ctx.get('systemPrompt')` 的所有调用方，确认仅有 `omnimux-bots` 通过 `registerBotTool` 使用 `tools.include`，`omnimux-browser` 与 `omnimux-inspiration` 直接通过 `ctx.get('systemPrompt')` 读取提示词服务（`omnimux-bots` 的 `agent-scopes.js:64` 仅在全局 `systemPrompt` 缺失时回退读取 `agent.ctx.get('systemPrompt')`）；无其他插件处于未度量状态。

## 免调研声明

本变更仅完善内部自动化测试套件夹具、只读不可枚举 Symbol 元数据与预算基线，不修改任何面向用户的功能交互、公共协议契约、依赖包或上游 `app/deepseek-harness/` 目录，且不放宽任何运行时权限或确认守卫，故豁免外部开源对标调研。
