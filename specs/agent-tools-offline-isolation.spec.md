# Agent Tools Suite 沙箱外网隔离修复

## 背景

`plugins/scripts/test-agent-tools.test.mjs` 的 Layer 2 沙箱隔离调用未拦截 `globalThis.fetch`，且 `plugins/scripts/agent-tools-suite/loader.mjs` 装载 `omnimux-market` 时沿用默认的远程 `https://api.skillhub.cn` 与 `aggregateChannels: ['custom', 'workbuddy', 'skillhub']`，导致 CI 环境下 `skillhub_search`、`skillhub_install` 等工具直接发起公网请求并在超过 3s 时失败。

## 改动

- 在 `plugins/scripts/agent-tools-suite/loader.mjs` 装载 `omnimux-market` 时注入离线配置（本地回环 `apiBase` / `webBase`、仅 `['custom', 'workbuddy']` 渠道、`timeoutMs: 1000`）。
- 在 `plugins/scripts/agent-tools-suite/execution-guard.mjs` 的 `testToolExecution` 作用域内将 `globalThis.fetch` 拦截为立即返回可控网络不可用错误，并在 `finally` 块恢复原 `fetch`。
- 在 `plugins/scripts/test-agent-tools.test.mjs` 新增沙箱拦截与市场工具离线回归用例。

## 回归验证

### Layer 2 沙箱外网隔离

- 输入范围：所有经 `loadAllPluginSurfaces()` 装载的插件工具（覆盖 `skillhub_search`、`skillhub_install`、`plugin_search`）及显式发起 `globalThis.fetch` 的模拟工具。
- 性质：`testToolExecution` 作用域内任何外网 `fetch` 必须被即时阻断且不得穿透调用外部 `globalThis.fetch`，调用结束后必须恢复原 `globalThis.fetch`；默认装载的 `omnimux-market` 工具在沙箱及 `skillhub_search({})` 正常执行时不得请求真实公网地址。
- 属性用例：`plugins/scripts/test-agent-tools.test.mjs`
- 撤回后失败：撤回 `plugins/scripts/agent-tools-suite/loader.mjs` 与 `plugins/scripts/agent-tools-suite/execution-guard.mjs` 修复并运行 `node --test scripts/test-agent-tools.test.mjs`，两条新增用例均在业务断言失败（14/16 通过，2 项失败）：`AssertionError [ERR_ASSERTION]: 沙箱内不应穿透调用外部 globalThis.fetch (2 !== 0)` 与 `AssertionError [ERR_ASSERTION]: skillhub_install 沙箱执行失败: 非受控崩溃: unexpected real fetch`。
- 恢复后通过：恢复上述两处修复后运行同一命令，16/16 用例全部通过，退出码为 0。
