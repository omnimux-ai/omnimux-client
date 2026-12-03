# 社媒运营登录建容器外键冲突、启动超时与跨源 CDP 断连修复

- **关联工单**：Issue #622
- **所属包**：`plugins/plugins/omnimux-social`

## 问题根因

1. **社媒分组误映射为 PiBrowse `project_id`**：`startLogin` 与兄弟路径 `bind_profile` 将账号分组标签（如 `group: 'default'`）传给 `driver.upsertProfile`，`normalizeProfilePayload` 把 `body.group` 当成 PiBrowse 数据库外键 `project_id` 写入 `profiles.upsert`，在 `projects` 表无对应记录时触发 SQLite `(code: 787) FOREIGN KEY constraint failed`。
2. **启动出口 IP 探测耗时击穿 15s 默认超时**：`fury-agent` 在每次 `profile.launch` 时都会向 `https://ipinfo.io/json` 发起出口探测（网络受限或缓慢时自身 HTTP 超时约 15 秒），直接击穿 `launchProfile` 默认 15s IPC 超时导致登录、发布预检与分析采集报 HTTP 504；同时无代理新建容器以 `timezone: null`、`languages: null` 落库，在出口探测失败时会退回 UTC 与 `en-US`。
3. **登录导流同步等待页面加载阻塞**：`startLogin` 调用 `openUrl` 时默认阻塞等待 `fury-agent` `page.navigate` 完整加载（TikTok 登录页实测约 21.7s），导致弹窗按钮长期停留在加载态。
4. **跨源导航导致登录监听 CDP 会话失效**：浏览窗从初始空白/探测页（如 `about:blank` 或 `http://fury.invalid/...`）跨源跳转至平台登录/创作者域时，Chromium 站点隔离切换渲染进程使原 CDP Target Session 失效（`Session with given id not found. (-32001)`），`inspectOnce` 仅告警未清理重建，导致后续轮询失去 DOM 与 Cookie 探活能力。

## 修复方案

1. **严格隔离分组标签与 `project_id`**：`normalizeProfilePayload` 仅识别 `project_id` / `projectId` / `group_id` / `groupId`，移除 `group` 别名；`startLogin` 与 `bind_profile` 不再向 `upsertProfile` 传入 `group`（非 `default` 分组可选写入 `tags`）。
2. **放宽 `launchProfile` 超时并默认无代理容器宿主时区语言**：将本地与团队路径（含 `team-client.js` 兄弟启动）的 `profile.launch` IPC 超时默认提升至 45s 以兜底上游 15s 出口探测窗口；仅当新建（`!existing`）且未绑定代理（`!proxyId`）且调用方未显式传值时，默认填入宿主 `timezone` 与 `languages`；代理绑定容器与更新已有容器保持既有/空值语义以继续跟随代理出口。
3. **非阻塞交互登录跳转、已打开容器复用与浏览器级 CDP 目标附着**：`openUrl` 新增 `waitUntilLoad = true` 开关，`startLogin` 传入 `waitUntilLoad: false` 时通过 `createCdpPageSession.callBrowser` 发起无 `sessionId` 的浏览器级 CDP `Target.createTarget` 在新标签页非阻塞加载目标登录页（记录 `activeTargetId`）、`Target.activateTarget` 并关闭初始占位页；回退 IPC 导航或后续以 `waitUntilLoad: true` 复用容器时清理 `activeTargetId`，防止旧值覆盖 `urlHint`；`launchProfile` 复用判定同步兼容 `fury-agent` 0.5.5 的 `"this profile is already open"` 与 `"already running"`；`createCdpPageSession` 优先附着 `activeTargetId` / 非 `http://fury.invalid/` 标签页并对初始化握手（`Target.getTargets`/`Target.attachToTarget`/`DOM.enable`）设置 5s 上限；`forceReauth` 在清 Cookie 并打开新登录页后同步释放旧 `about:blank` 会话。
4. **跨源与断网陈旧 CDP 会话自动销毁重连**：`inspectOnce` 识别 `Session with given id not found` / `Target closed` / `CDP WebSocket closed` / `CDP WebSocket is already closed` / `Detached from target` / `not attached` / `-32001` 等断连信号并通过 `{ identity, staleCdp }` 返回（不污染公开 `session.detected`），`runPollLoop` 在检测与稳态复检阶段释放失效会话并置空，下一轮自动调用 `driver.openCdpPage` 重新附着到当前活跃页面。

## 新用户基线

- 在完全干净的 `$DSH_HOME/omnimux/social/` 目录下，用户点击「添加账号 -> 开始登录」或「绑定新建容器」时，无论是否已创建 PiBrowse 项目、是否配置代理、是否触发 `forceReauth` 重登或目标页是否触发跨源站点隔离切换，均能直接创建独立指纹容器、稳定唤起真实隔离浏览窗并持续监听登录完成自动导入，全程不再出现 SQLite 787 外键报错、15s 启动超时、`already open` 502 复用失败、20s CDP 附着挂死或 `-32001`/断连会话失联。

## 证伪方式

- `plugins/plugins/omnimux-social/src/engine/login-chain-fixes.test.js`：6 项回归测试在未打补丁基线上逐一复现失败（`project_id === 'default'`、SQLite 787 抛错、缺少 45s 启动超时、`-32001` 会话失联超时、`this profile is already open` 502 报错与选中 `http://fury.invalid/` 占位页、轮询间隙 `"CDP WebSocket is already closed"` 超时及非浏览器级 `Target.*` 帧），应用修复后 6/6 转绿。
- 隔离目录全链路真实运行态验证：指向真实 `fury-agent` 与 Chromium Core 跑通自动就绪、`start_login` 建容器与拉起、CDP 登录轮询与 `cancel_login` 关窗、`bind_profile`、`forceReauth`、代理与黑名单 CRUD、容器克隆/洗白/回收站与清空、防关联预检、发布预检与分析拉取，并确认 `dispose()` 退出后零残留进程与外部数据零改动。
