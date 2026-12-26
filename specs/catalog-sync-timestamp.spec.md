# 模型目录同步时间展示与内存态刷新修复

## 背景与目标

设置页「模型目录同步」卡片当前展示的是目录内容的生成时间（`snapshot.generatedAt`），而不是最近一次成功同步的时间（`snapshot.fetchedAt`）。当云端目录内容无变化时，`acceptRefresh` 返回 `unchanged`，后台仅推进了磁盘元数据里的 `fetchedAt`，既没有同步更新内存中已选中的快照副本的 `fetchedAt`，前端也仍继续读取 `generatedAt`，导致用户点击「立即同步」成功后页面时间不更新。

目标：
1. 前端「模型目录同步」状态优先展示合法可解析的 `snapshot.fetchedAt`，在离线或内置目录尚未同步过（无 `fetchedAt` 或值非法/纯空白）时回退合法的 `snapshot.generatedAt`，两者均缺失时展示 `models.syncUnknown`；绝不读取失败请求也会推进的 `refresh.fetchedAt`。
2. 后台在内容无变化（`unchanged`）的成功刷新路径上，同步推进内存中活跃快照的 `fetchedAt`（校验摘要/展示摘要匹配且不回退时间戳，并在调用 `onUnchanged` 重建视图之前完成）；在 `resolve()` 中，仅当活跃内存副本与已接受的磁盘副本内容指纹与展示指纹均一致且磁盘 `fetchedAt` 更新时才采用更新后的磁盘 `fetchedAt`，且不将已丢弃磁盘缓存的 `fetchedAt` 泄漏给 `bundled` 等其他胜出副本。

## 假设

1. `ModelsSettingsCard.jsx` 中的 `CatalogSyncPanel` 原本读取 `snapshot?.generatedAt` 渲染更新时间，未读取 `snapshot?.fetchedAt`，因此在云端目录无内容变化时即便后台同步成功，界面显示时间也不会推进。
2. `catalog/cloud/refresh.js` 在 `unchanged` 分支只调用 `store.markFresh({ fetchedAt })` 更新磁盘 `meta.json`，未推进 `live` 内存副本的 `fetchedAt`；`catalog/cloud/live.js` 的 `setMemory` 未接收调用方传入的 `fetchedAt`，且 `resolve()` 在 `memory` 与 `disk` 同为最新并列胜出时优先返回 `memory` 较旧的 `fetchedAt`，导致同一进程内诊断接口返回的 `snapshot.fetchedAt` 停留在初次变更同步的时刻。
3. 失败请求（网络错误、HTTP 非 2xx、空响应、`disappearance-guard`）只会调用 `store.markStale` 与更新 `refresher.state().fetchedAt`，不会更新 `store` 或 `memory` 的 `fetchedAt`；因此让界面读取 `snapshot.fetchedAt || snapshot.generatedAt` 可以保证成功同步（含内容无变化）必推进时间，失败同步不伪造更新时间，且离线内置目录仍保留原有兜底展示。
4. `account-view.js` 透传可选 `now` 后，可在无真实等待的条件下用可控时钟完整验证变更同步、无变化同步、失败同步及重启后从磁盘加载的诊断时间演进。

## 证伪方式

若出现以下任一可观测结果，即证明上述假设不成立：

1. 运行 `live.test.js`、`refresh.test.js` 与 `account-view.test.js` 时，在内容无变化（`unchanged`）刷新后，`live.resolve().fetchedAt` 或 `catalogDiagnostics().snapshot.fetchedAt` 仍停留在 `T1` 而未更新到 `T2`，或在失败刷新（`T3`）后被误推进到 `T3`。
2. 当 `memory` 与 `disk` 内容指纹一致且 `disk.meta.fetchedAt` 更新时，`live.resolve().fetchedAt` 未返回更新值；或当 `memory` 与 `disk` 内容指纹不同时，误借用了磁盘的 `fetchedAt`。
3. 运行 `catalog-sync-timestamp.e2e.test.js` 时，点击「立即同步」返回 `unchanged` 后界面时间未更新到 `T2`，或同步失败后时间被推进到 `T3`、或缺少错误提示、或内置目录无 `fetchedAt` 时未回退显示 `generatedAt`、或出现控制台错误与横向溢出。

可执行验证命令：

- `node --test plugins/plugins/omnimux/src/catalog/cloud/live.test.js plugins/plugins/omnimux/src/catalog/cloud/refresh.test.js plugins/plugins/omnimux/src/catalog/cloud/account-view.test.js`
- `node --test plugins/plugins/omnimux/src/client/catalog-sync-timestamp.e2e.test.js`

## 免调研声明

本次改动为 L1 单点缺陷修复，仅涉及 `plugins/plugins/omnimux` 内部既有的 `catalog/cloud` 时间戳维护逻辑与设置页 `CatalogSyncPanel` 字段读取，不新增依赖、不变更公开契约或持久化 Schema、不引入新交互范式，无需外部开源对标调研。

## 回归验证

### 内容无变化时内存态 `fetchedAt` 未同步推进

- 输入范围：使用可控时钟（`T1 < T2 < T3 < T4`）依次执行变更同步（`T1`）、内容无变化强制同步（`T2`）、失败同步（网络错误 / HTTP 503 / 空响应 / `disappearance-guard`，`T3`）以及模拟重启后的无变化同步（`T4`），并覆盖 `markMemoryFresh` 空态/有态与 `memory`/`disk` 指纹相同或不同的解析场景。
- 性质：变更与无变化成功同步均推进 `snapshot.fetchedAt` 至当次同步时刻且保持 `snapshot.generatedAt` 不变（无变化时）；失败同步只更新 `refresh.fetchedAt` 与 `errorCode`，不推进 `snapshot.fetchedAt`；`resolve()` 仅在 `memory` 与已接受的 `disk` 内容指纹完全一致时采用更新的磁盘 `fetchedAt`。
- 属性用例：`plugins/plugins/omnimux/src/catalog/cloud/refresh.test.js`
- 撤回后失败：仅撤回 `live.js` 与 `refresh.js` 并运行 `node --test plugins/plugins/omnimux/src/catalog/cloud/live.test.js plugins/plugins/omnimux/src/catalog/cloud/refresh.test.js plugins/plugins/omnimux/src/catalog/cloud/account-view.test.js`，退出码为 1（`19 pass / 4 fail`）。其中 `refresh.test.js` 业务断言失败（`actual: '2026-10-24T12:00:00.000Z'`，`expected: '2026-10-24T12:15:00.000Z'`），`account-view.test.js` 业务断言失败（`actual: '2026-10-24T12:00:00.000Z'`，`expected: '2026-10-24T12:20:00.000Z'`），`live.test.js` 同指纹磁盘时间断言失败（`actual: '2026-10-24T12:00:00.000Z'`，`expected: '2026-10-24T03:00:00.000Z'`；另 `markMemoryFresh` 用例因撤回移除了该函数报 `TypeError: live.markMemoryFresh is not a function`）。
- 恢复后通过：恢复 `live.js` 与 `refresh.js` 后同一命令全部通过（`23 pass / 0 fail / 0 skipped`，退出码 0）。

### 模型目录同步卡片未展示最近一次成功同步时间

- 输入范围：暗色桌面（`960px`）、亮色桌面（`960px`）、暗色窄屏（`390px`）下挂载真实 `ModelsSettingsCard` 与宿主主题样式，模拟初始诊断（`generatedAt: T1`、`fetchedAt: T1`）、点击「立即同步」返回 `unchanged` 后诊断返回 `fetchedAt: T2`、再次点击失败后诊断保持 `snapshot.fetchedAt: T2` 且 `refresh.fetchedAt: T3`（并验证派发刷新事件重拉过期诊断后仍保持 `T2 (已过期)`），另设内置目录兜底（`fetchedAt: null`、`generatedAt: T0`、`stale: true`）。
- 性质：点击「立即同步」返回内容无变化后界面显示时间更新为 `T2` 且无错误提示；同步失败后界面时间停留在 `T2`（不显示 `T3`）并呈现错误提示；重拉过期诊断后显示 `T2 (已过期)` 且不含 `T3`；无 `fetchedAt` 的内置目录回退显示 `T0 (已过期)`；亮暗与窄屏均无控制台报错且横向溢出不超过 `1px`。
- 属性用例：`plugins/plugins/omnimux/src/client/catalog-sync-timestamp.e2e.test.js`
- 撤回后失败：仅撤回 `ModelsSettingsCard.jsx` 并运行 `node --test plugins/plugins/omnimux/src/client/catalog-sync-timestamp.e2e.test.js`，退出码为 1（`0 pass / 1 fail`），断言失败：`unchanged sync must advance displayed timestamp to T2`（`actual: '2026/12/26 04:24:38'`，`expected: '2026/12/26 10:25:44'`）。
- 恢复后通过：恢复 `ModelsSettingsCard.jsx` 后同一命令全部通过（`1 pass / 0 fail / 0 skipped`，退出码 0）。
