# WebSocket HMR 断连与关停期间取消重载

## 需求与依据

桌面开发版在退出或重启窗口（Host 进入 `shutdown.dispose` 至 `shutdown.complete`）内，同步工具更新多个插件包触发 `omnimux:hmr:rebuilt` 后，渲染进程 `installWebSocketHmr` 仍会继续排空 `state.queue`，在 `/plugins` 路由已注销或服务端关闭时为每个插件连续发起两次失败脚本加载并输出 `omnimux: HMR reload failed for <plugin>`（`bundle script plugins/??<plugin>/client.js&rev=<rev> failed to load (2 attempts)`）。

修复仅收口在 `plugins/plugins/omnimux/src/hmr/client.js`：

1. 订阅 `omnimux:disconnected`，断连时推进连接世代、标记断连并中止在途 `/omnimux/hmr/revisions` 请求；`omnimux:connected` 重连时再次推进世代、恢复连接状态并触发快照对账。
2. `reload(id, rev, queuedEpoch)` 在失效缓存前及 `prefetch` 返回后检查卸载、断连与世代变化，取消旧连接排队任务并避免误卸载 `entry.fiber`。
3. 失败分支对已卸载/断连/世代过期及 `Main Realm is disposed` 直接跳过报错；若脚本加载失败发生在 `omnimux:disconnected` 抵达前的短暂竞态窗口，仅在失败路径对 `/omnimux/hmr/revisions` 做 1500ms 有界探测，确认返回 `503`/`404` 或网络不可达时按关停中断跳过报错。对 `200`/`401`/`403`/`500`、探测超时（`AbortError`）以及其他非脚本加载异常，继续原样记录错误。

## 回归验证

### 断连与关停竞态下的 HMR 重载取消与报错边界

- 输入范围：多插件队列（`omnimux-assets`、`omnimux-influencer`），覆盖断连取消在途快照与队列重载、`prefetch` 期间断连/卸载、`omnimux:disconnected` 前旧队列在重连后的世代隔离，以及脚本加载失败时的 `503`/`404`/网络异常、`Main Realm is disposed` 与 `200`/`401`/`403`/`500`/探测 `AbortError` 分支。
- 性质：断连或卸载后不再执行旧连接重载、不报错且在重连后按最新快照补齐；仅确认 Host 不可用或 Realm 已销毁时抑制脚本加载失败日志，Host 仍可达或探测超时时保留 `omnimux: HMR reload failed for <plugin>` 错误日志。
- 属性用例：`plugins/plugins/omnimux/src/hmr/client.test.js`
- 撤回后失败：在隔离工作树将 `plugins/plugins/omnimux/src/hmr/client.js` 临时恢复为基线版本并运行 `node --test plugins/plugins/omnimux/src/hmr/client.test.js`，退出码为 1（12 pass / 4 fail）：快照请求未中止（`false !== true`）、`http-503` 场景误报 `omnimux: HMR reload failed for omnimux-assets`、重连后误执行 `invalidate:omnimux-assets:v1-stale`（`true !== false`）、卸载后 `prefetch` 拒绝仍记录错误日志。
- 恢复后通过：恢复修复代码后重跑 `node --test plugins/plugins/omnimux/src/hmr/client.test.js`，退出码为 0（16 pass / 0 fail）。
