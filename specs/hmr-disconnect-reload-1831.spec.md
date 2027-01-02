# WebSocket HMR 断连与关停期间取消重载

## 需求与依据

桌面开发版在退出或重启窗口（Host 进入 `shutdown.dispose` 至 `shutdown.complete`）内，同步工具更新多个插件包触发 `omnimux:hmr:rebuilt` 后，渲染进程 `installWebSocketHmr` 仍会继续排空 `state.queue`，在 `/plugins` 路由已注销或服务端关闭时为每个插件连续发起两次失败脚本加载并输出 `omnimux: HMR reload failed for <plugin>`（`bundle script plugins/??<plugin>/client.js&rev=<rev> failed to load (2 attempts)`）。

修复仅收口在 `plugins/plugins/omnimux/src/hmr/client.js`：

1. 订阅 `omnimux:disconnected`，断连时推进连接世代、标记断连并中止在途快照请求、可用性探测与延迟重试定时器；`omnimux:connected` 重连时再次推进世代、中止旧探测、清除重试定时器、恢复连接状态并触发快照对账。
2. `reload(id, rev, queuedEpoch, attempt)` 在失效缓存前及 `prefetch` 返回后检查卸载、断连与世代变化，取消旧连接排队任务并避免误卸载 `entry.fiber`；进入 `entry.fiber` 卸载与 `entry.refresh()` 阶段后标记 `attempt.teardownStarted = true`，确保 Hub 自重载在旧驱动已卸载后仍如实记录失败日志。
3. 失败分支在卸载前对已卸载/断连/世代过期及 `Main Realm is disposed` 直接跳过报错；若脚本加载失败发生在 `omnimux:disconnected` 抵达前的短暂竞态窗口，仅在失败路径以可中止 `Promise.race`（1500ms 超时）探测 `/omnimux/hmr/revisions`，确认返回 `503`/`404` 或非 `AbortError` 网络错误时跳过当次报错，并在仍未断连时安排一次 1500ms 延迟对账重试（`reportUnavailable: true`，断连或卸载时取消），以防瞬态故障让已失效版本滞留或掩盖持续 `404`/`503`。常规连接时的 `reconcile()` 仍忽略瞬态 `503`。对 `200`/`401`/`403`/`500`、探测超时（`AbortError`）、其他非脚本加载异常及 `teardownStarted` 后的任何失败，继续原样记录错误。

## 回归验证

### 断连与关停竞态下的 HMR 重载取消与报错边界

- 输入范围：多插件队列（`omnimux-assets`、`omnimux-influencer`、`omnimux`），覆盖断连取消在途快照与队列重载、`prefetch` 期间断连/卸载、`omnimux:disconnected` 前旧队列在重连后的世代隔离、Hub 自重载卸载旧驱动后 `entry.refresh()` 抛错、脚本加载失败时的 `503`/`404`/网络异常、`Main Realm is disposed`、`200`/`401`/`403`/`500`/真实 1500ms 探测超时，以及未收到断连帧时的瞬态 `503` 恢复、持续 `404`/`503` 暴露和忽略 `signal` 的探测取消。
- 性质：断连或卸载后不再执行旧连接重载或堵塞队列，重连后按最新快照补齐；Hub 自重载进入卸载阶段后的异常仍如实报错；仅确认 Host 不可用或 Realm 已销毁时抑制当次脚本加载失败日志，未断连时通过有界延迟对账恢复或暴露持续 `404`/`503`；Host 仍可达或探测超时时保留 `omnimux: HMR reload failed for <plugin>` 错误日志。
- 属性用例：`plugins/plugins/omnimux/src/hmr/client.test.js`
- 撤回后失败：在隔离工作树将 `plugins/plugins/omnimux/src/hmr/client.js` 临时恢复为 `origin/main` 基线并运行 `node --test plugins/plugins/omnimux/src/hmr/client.test.js`，退出码为 1（14 pass / 8 fail）；临时恢复为上一轮提交（延迟重试仍吞掉持续 `503`）并运行同一测试，退出码为 1（21 pass / 1 fail：`expected persistent HTTP 503 retry to surface snapshot error`）。
- 恢复后通过：恢复最终修复代码后重跑 `node --test plugins/plugins/omnimux/src/hmr/client.test.js`，退出码为 0（22 pass / 0 fail）。
