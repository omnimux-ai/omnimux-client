# Fix: Default New Social Accounts to AI-Enabled and Enforce `agent_usable` Across Agent & MCP Tools

Tracking Issue: #852

## Root Causes

1. `AccountsStore.create` in `plugins/plugins/omnimux-social/src/accounts/store.js` only defaulted `agent_usable` to `true` when `caller === 'ui'`, while forcing `agent_usable: false` for Agent-initiated flows (`social_accounts_manage` with `action: "create"` or interactive `action: "start_login"`).
2. When `agent_usable === false`, only publish draft/preflight/inject/confirm steps and `social_analytics` sync filtered checked accounts; `social_accounts_manage`, `social_runtime_manage`, `social_team_sync`, `social_risk_manage`, `social_data_collect` (and `omnimuxSocial` Cordis seam), publish `resolve_uncertain`/`delete`, and raw `mcp__omnimux-social-browser__fury_*` MCP tools lacked unified `agent_usable` enforcement.

## 回归验证

### 新建账号默认允许 AI 调用与全通道权限硬拦截（含 MCP 预执行守卫）

- 输入范围：全部 10 个支持平台的新建/交互登录自动导入场景（UI 与 Agent 调用方）、已关闭 `agent_usable=false` 账号的重复登录与无 `accountId` / `handleHint` 登录重绑防护、受控 `social_*` 工具与跨插件 `omnimuxSocial` Seam 全量变更/浏览器/扩展通配与 `mirror_start` (`profileIds`)/代理/采集前置拦截、`resolveUncertain` 与队列化 `confirmPublish` 异常重检，以及按环境 ID 或精确/回收站环境名称（含 sidecar 离线空列表 fail-closed、缺参目标工具 fail-closed、共享环境、已归档替代、异常故障 fail-closed、中止信号与允许状态切换）触发的 `mcp__omnimux-social-browser__fury_*` `tools/pre-execute` 预执行调用（属性测试 `seed: 8510`）。
- 性质：无论经 UI 或 Agent 渠道新建或首次登录导入账号，默认写入 `agent_usable: true` 且禁止 Agent 直接修改或传入该字段；当主人用户在 UI 将账号切为 `agent_usable: false` 后，UI 自身仍可正常操作，而所有 `social_*` 变更/启停/发布/同步/采集与 `mcp__omnimux-social-browser__fury_*` 调用（含离线或回收站解析）一律拒绝并返回 `account-not-usable`（匿名目标采集分流仅使用无绑定用户的匿名采集容器，读取失败 fail-closed）。
- 属性用例：`plugins/plugins/omnimux-social/src/accounts/agent-permission-guard.test.js`
- 撤回后失败：临时撤回 `store.js` 默认开启与 `permission.js` 中 `createMcpBrowserPermissionGuard` 校验后运行 `node --test plugins/plugins/omnimux-social/src/accounts/agent-permission-guard.test.js`，5 项用例全部失败，依次于第 38 行报 `AssertionError: false !== true`、第 162 行属性测试（`seed: 8510`，反例 `["tiktok","aaa","__-0","id"]`）报 `AssertionError: undefined !== 'deny'`、第 305 行报 `AssertionError: false !== true`、第 604 行报 `AssertionError: undefined !== 'deny'`、第 716 行报 `AssertionError: undefined !== 'deny'`，退出码 `1`。
- 恢复后通过：恢复 `store.js` 与 `permission.js` 修复后重跑同一命令，5 项用例全部通过（合 `store.test.js` 共 8 项全部通过），退出码 `0`。
- 覆盖边界：通过真实 `apply(ctx)` 插件装配、dispatcher、HTTP 路由、登录流程与 `tools/pre-execute` 事件管道覆盖全部代码路径与协议契约；真实 Electron Dev 运行时与外部 `fury-agent mcp` 进程联调需重启 Dev 后端到端复验。

## 旧标准变更

- `plugins/plugins/omnimux-social/src/accounts/store.test.js` :: `rejects agent attempts to set or toggle agent_usable while allowing direct UI owner toggles`

  原断言在 `accountsStore.create(..., { caller: 'agent' })` 后断言 `acc.agent_usable === false`。因 Issue #852 修正产品默认策略：无论 UI 还是 Agent 渠道新建/首次登录导入账号均默认 `agent_usable: true`（同时保留禁止 Agent 传参或修改该开关的 `account-permission-owner-only` 限制）；新标准下先断言默认 `true`，再由 UI 置为 `false` 继续验证 UI 独占锁与全通道阻断（证据：`store.test.js` 与 `agent-permission-guard.test.js`）。

- `plugins/plugins/omnimux-social/src/accounts/store.test.js` :: `defaults UI accounts to agent_usable=true while preserving explicit overrides and agent false lock`

  原用例名与末条断言假定 `caller: 'agent'` 创建的账号默认 `agent_usable === false`。按 Issue #852 新规范，UI 与 Agent 新建账号均默认 `agent_usable: true`，仍支持 UI 创建时显式指定 `agent_usable: false`；新用例已同步更新名称与末条期望值（证据：`store.test.js` 与 `agent-permission-guard.test.js`）。
