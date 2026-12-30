# 对标账号采集更新可靠性修复

关联工单：[#1505](https://github.com/omnimux-ai/omnimux-client/issues/1505)

## 假设

1. 灵感社区账号监控前端 `use-rival-feed.js` 将终身计数器 `issued.current >= 40` 同时用于后台轮询、筛选切换与分页加载，批量刷新 15 个账号时轮询会在数分钟内耗尽上限并锁死页面显示「读取失败」；同时 `watchAccounts` 在多账号串行推进时不重置停滞计数，超时后也未清理残留的「已提交 N 个账号的采集」横幅。
2. `omnimux-social` 的 `resident-session-pool.js` 在新建空白任务页前先带着站点 `urlHint` 挂载既有重型标签页，并在 `cdp-session.js` 中对 `DOM.enable` 施加同步超时（现新建空白任务页直接跳过建链期 `DOM.enable` 并改为操作前懒启用，非空白页限定 5 秒非致命超时；建链失败主动关闭已创建空白页并按实际归属返回 `blankTaskTarget`）；`openTaskTab` 捕获异常后静默返回 `null`，`pibrowse-pages.js` 默认仅重试 6 次（间隔 350ms）且未向建链传递剩余壁钟超时预算。此外 `rival-refresh.js` 的 `executeJob` 无单任务超时与取消信号兜底，`scrollHuman` 滚轮派发沿用 20 秒超时，单个渲染器卡死会阻塞整条串行队列。
3. `rival-accounts-service.js` 在已包含 `rival-accounts` 的 `rivalPaths.mediaDir` 上重复拼接目录名，将头像与封面写入双层目录导致媒体路由 404；下载后未调用 `alignMediaExtension` / `isKnownUnrenderableCover` 对齐后缀，导致无后缀 WebP 资源落盘为 `.mp4`；缓存查询误用不存在的 `store.getConfig()` / `store.listPosts()` 且只索引 `external_id` / `post_id` / `source_url`；`RivalAccountFilter.jsx` 头像 `<img>` 缺少失败回退。
4. `target-url.js`、`collectors/x.js` 与 `collectors/instagram.js` 直接将包含前导 `@` 路径段的 `https://x.com/@handle` 或 `https://www.instagram.com/@handle` 作为采集目标 URL 导航，未规范化为平台标准 `/handle` 路径。

## 证伪方式

1. 若修复前端轮询预算与进度观察后，在模拟超过 40 次轮询且多账号持续推进的场景下仍报 `error.generic`、切换筛选失效、提前超时或超时后残留 `rivalAccounts.refresh.queued` 横幅，或短时间窗内非轮询风暴（40+ 次）不再触发 `error.generic` 保护，则第 1 条假设或实现不成立。
2. 若在 `cdp-session.js` 中启用 `createBlankTarget` 时仍同步调用 `DOM.enable`、attach 失败后未关闭已创建空白页、空 `createTarget` 回落仍宣称 `blankTaskTarget: true`、或 `resident-session-pool.js` 仍吞掉 `openTaskTab` 错误消息、或 `pibrowse-pages.js` 未在壁钟上限内停止重试、或 `rival-refresh.js` 在前序账号超时后未中止信号/产生未捕获拒绝或阻塞后续账号，则第 2 条假设或实现不成立。
3. 若使用真实 `resolveRivalPaths`、`createRivalAccountsStore` 与媒体流路由跑完 `runCycle` 后，无后缀 WebP/JPEG 文件仍落盘在双层 `rival-accounts/rival-accounts/`、扩展名仍为 `.mp4`、媒体路由未返回 200 及正确 `Content-Type`、合法缓存仍重复下载、历史 `.mp4` 损坏缓存未自愈、不可渲染 HEIC 未清理回退，或 `RivalAccountFilter` 在图片失败后未回退首字母，则第 3 条假设或实现不成立。
4. 若 X 与 Instagram 单段 `/@handle` 主页链接未规范化为 `/handle` / `/handle/`，或误改写 TikTok、YouTube 的 `/@handle` 与单帖链接，则第 4 条假设或实现不成立。

## 免调研声明

本次改动属于既有 `omnimux-inspiration` 与 `omnimux-social` 模块内部的 bug 修复，完全沿用仓内既有的 `use-rival-feed` 轮询观察、`resolveRivalPaths` 媒体目录契约、`downloader.js` 字节嗅探辅助函数、`resident-session-pool` 空白任务页隔离与 `rival-refresh` 串行退避状态机，不新增依赖、不引入新交互范式，也不变更跨插件或对外持久化公共协议，因此豁免外部开源对标调研。

## 回归验证

### 前端轮询预算与多账号进度观察

- 输入范围：多账号持续推进采集超过 40 次轮询、单账号停滞超时，以及 10 秒窗内非轮询风暴请求（40 次以上）。
- 性质：轮询不消耗非轮询风暴预算且在持续推进时重置停滞计数；无进展超时后清理 `rivalAccounts.refresh.queued`；短窗非轮询风暴仍触发 `error.generic`。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/client/use-rival-feed-poll.test.js`
- 撤回后失败：`node --test plugins/plugins/omnimux-inspiration/src/client/use-rival-feed-poll.test.js` 退出码 1（16 pass / 2 fail）：`allows >40 polled reads plus user actions without tripping error.generic` 断言失败（`expected >=44 account polls, got 32`）；`clears queued banner when polling times out with no progress, while preserving storm guard for non-polled bursts` 断言失败（`timeout must clear stale queued notice banner`）。
- 恢复后通过：同一命令退出码 0（18 tests / 18 pass / 0 fail）。

### 媒体本地化路径、格式对齐与缓存复用

- 输入范围：真实 `resolveRivalPaths` 目录结构下的无后缀 WebP/JPEG/HEIC 远程封面与头像、合法本地缓存及历史误存的 `.mp4` 缓存。
- 性质：文件落盘于 `<mediaDir>/rival-accounts/<accountId>/` 单层目录并按魔数对齐扩展名，不可渲染 HEIC 被清理回退，有效缓存通过 `readPosts` 复用，历史非图像后缀缓存自动重拉，真实媒体路由返回 200 及匹配类型。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/batch1-recovery-and-upload.test.js`
- 撤回后失败：`node --test plugins/plugins/omnimux-inspiration/src/batch1-recovery-and-upload.test.js` 退出码 1（7 pass / 1 fail）：断言失败（`must never double-nest rival-accounts directory`, `actual: true, expected: false`）。
- 恢复后通过：同一命令退出码 0（8 tests / 8 pass / 0 fail）。

### CDP 空白任务页建链与 DOM 懒启用

- 输入范围：`createBlankTarget: true` 的隔离会话建链、attach 失败后的孤立空白页清理、以及 `Target.createTarget` 返回空 `targetId` 时的归属判定。
- 性质：新建空白任务页跳过同步建链期 `DOM.enable` 并在 DOM 操作前懒启用；attach 失败后主动关闭 `createdTargetId`；空 `createTarget` 回落时保持 `blankTaskTarget: false`。
- 属性用例：`plugins/plugins/omnimux-social/src/engine/cdp-session.test.js`
- 撤回后失败：`node --test plugins/plugins/omnimux-social/src/engine/cdp-session.test.js` 退出码 1（6 pass / 2 fail）：新建空白页用例失败，孤立页清理断言失败（`actual: [], expected: [ 't_orphan' ]`）。
- 恢复后通过：同一命令退出码 0（8 tests / 8 pass / 0 fail）。

### 会话池空白任务页直连与建链错误透出

- 输入范围：驱动返回 `blankTaskTarget: true` 及 `openCdpPage` 抛出具体连接错误的场景。
- 性质：直连空白任务页无需冗余二次创建；建链失败保留错误摘要并写警告日志，不再静默吞掉为 `null`。
- 属性用例：`plugins/plugins/omnimux-social/src/engine/resident-session-pool.test.js`
- 撤回后失败：`node --test plugins/plugins/omnimux-social/src/engine/resident-session-pool.test.js` 退出码 1（6 pass / 1 fail）：`uses blankTaskTarget directly in a single attach and surfaces real openCdpPage errors with warning logs` 严格相等断言失败（`actual: undefined, expected: true`）。
- 恢复后通过：同一命令退出码 0（7 tests / 7 pass / 0 fail）。

### 冷启动端口延迟重试与壁钟上限

- 输入范围：延迟写入调试端口文件以及持续无法连接的 `openCdpPage` 冷启动重试场景。
- 性质：在默认重试与 `cdpConnectTimeoutMs` 壁钟上限内等待端口就绪并在超时后及时停止重试。
- 属性用例：`plugins/plugins/omnimux-social/src/engine/pibrowse-fixes.test.js`
- 撤回后失败：`node --test plugins/plugins/omnimux-social/src/engine/pibrowse-fixes.test.js` 退出码 1（6 pass / 1 fail）：`wall-clock ceiling must stop retries promptly` 断言失败（`actual: false, expected: true`）。
- 恢复后通过：同一命令退出码 0（7 tests / 7 pass / 0 fail）。

### 采集串行队列单任务超时保护

- 输入范围：前序账号 `runCycle` 永不返回且后续账号仍在队列等待的串行调度场景。
- 性质：超过 `jobTimeoutMs` 后将卡死任务转为 `backoff` 并放行后续排队账号。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/rival/rival-refresh.test.js`
- 撤回后失败：`node --test plugins/plugins/omnimux-inspiration/src/rival/rival-refresh.test.js` 挂起并触发 15 秒超时（`exit=1`, `err=ETIMEDOUT`），前序卡死任务持续阻塞后续队列。
- 恢复后通过：同一命令退出码 0（40 tests / 40 pass / 0 fail）。

### X 与 Instagram 主页链接规范化

- 输入范围：带前导 `@` 或 `@@` 的 X / Instagram 单段主页链接、TikTok / YouTube `/@handle` 主页链接及单帖链接。
- 性质：仅 X 与 Instagram 单段主页路径规范化为无 `@` 形式，TikTok/YouTube 主页与单帖 URL 保持不变。
- 属性用例：`plugins/plugins/omnimux-social/src/analytics/target-collector.test.js`
- 撤回后失败：`node --test plugins/plugins/omnimux-social/src/analytics/target-collector.test.js` 退出码 1（14 pass / 1 fail）：`deepStrictEqual` 失败（actual 保留 `https://x.com/@demo_creator`、`https://x.com/@@demo_double`、`https://www.instagram.com/@demo_ig`，expected 为去 `@` 后的规范地址且 TikTok `/@demo_tt` 不变）。
- 恢复后通过：同一命令退出码 0（15 tests / 15 pass / 0 fail）。

### 账号筛选列表头像加载失败回退首字母

- 输入范围：`AccountFilterRow` 传入失效本地头像路径触发 `<img>` `error` 事件，随后更新为有效头像地址。
- 性质：失效图片触发 `error` 后移除 `<img>` 并回退渲染 `row.initial`，当 `row.avatarUrl` 更新后重新挂载新 `<img>`。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/client/rival-refresh-avatar.e2e.test.js`
- 撤回后失败：`node --test plugins/plugins/omnimux-inspiration/src/client/rival-refresh-avatar.e2e.test.js` 退出码 1（0 pass / 1 fail）：`失效头像触发 error 后回退首字母，更新 URL 后重新渲染 img` 严格相等断言失败（`actual: '/omnimux/inspiration/local/media/missing/broken.jpg', expected: null`）。
- 恢复后通过：同一命令退出码 0（1 test / 1 pass / 0 fail）。
