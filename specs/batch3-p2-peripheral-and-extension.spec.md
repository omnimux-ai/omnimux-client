# Batch 3 (P2) 外围管理与浏览器扩展异步任务恢复及持久化收敛

追踪工单：[#1311](https://github.com/omnimux-ai/omnimux-client/issues/1311)

## 概述

收敛第三批（P2 外围管理与扩展）6 个模块的异步任务状态、切页/刷新恢复、并发防重入与受管本地持久化，保持全部既有 Agent 工具 schema 零破坏变更：

- `omnimux-social`（15 工具不变）：`stageMedia` 补齐魔数校验并采用嗅探结果落盘；数据同步支持可选 `async: true` 与取消/单飞去重并接通进度中心；设备批处理补齐单飞去重与取消；自动化任务接入进度中心并在计划/执行/养号抽屉/矩阵审计补齐同步 ref 防双击锁；任务中心弹窗补齐取消/重试操作；移除冗余通知成功提示；发布草稿（仅元数据引用）持久化至 `sessionStorage`。
- `omnimux-market`（15 工具不变）：`Marketplace` 挂载时从 `pluginInstallStatus` 恢复进行中安装状态与待重启目标并支持 `pluginInstallCancel` 取消；`installSkill`/`uninstallSkill` 增加按 slug 单飞串行锁并补齐 `DetailCard` 防双击与禁用态；`fetchBytes` 改为流式运行字节上限截断；头像/图标缓存写盘与本地/市场图标读盘补齐 `lstatSync` 非符号链接、`realpathSync` 根目录包含与体积上限校验；远程头像与图标统一经本地图标代理路由。
- `omnimux-bots`（29 工具不变）：`memory-tidy` 增加按作用域共享 `activeTidies` 单飞锁并暴露 `isTidying` 与 `memoryView.tidying`；`MemoryPanel` 将整理状态与常规条目编辑解耦并补齐同步 ref 防双击锁；`LocalAgentsPanel` 补齐 `inFlightRef`；`readAttachmentBytes` 回退路径改为异步 `fs/promises` 并补齐非符号链接、受保护目录、10 MiB 上限与光栅魔数校验；群聊草稿与失败重发凭证持久化至 `sessionStorage`。
- `omnimux-browser`（27 工具不变）：修复配对批准后轮询并发误报 `expired` 并将进行中配对元数据持久化到 `chrome.storage.session` 供 Worker 重启续接；侧栏 `PAGE_CONTEXT_UPDATE` 走载荷清洗且 `saveMediaToHostInspiration` 仅允许 `http(s):` 媒体 URL；`MediaSnifferBar` 移除图片芯片乐观亮起状态并透传保存禁用态；发送成功与切换会话时清理 `activeMediaItems`；补齐灵感保存、`DomFillButton`、`FormDraftCard`、`DshInstanceSelector`、`WorkspaceSelector` 卸载/定时器清理与同步防重入锁。
- `omnimux` 核心设置与引用分发（57 工具不变）：`RuntimeModeSection` 按操作域拆分 `busy` 状态（避免 120s 全页锁页签与错误显示「正在测试连接…」），云端登录委托 `ensureLogin` 并补齐加载态，暴露 `updatingIds` 并在重挂/409 时恢复更新中状态；`use-agent-oauth` 补齐启动/提交防双击锁、卸载守卫与 5 次连续轮询失败熔断；`use-omnimux-auth`、`FfmpegSettingsSection`（按按钮隔离加载态并恢复初始读取失败）、`ReferenceStorageSection`（409 自动重载版本）、`ProviderConfigPanel`、`ModelsSettingsCard`、`ProfileSection`、`DshPluginsSection`、`TextKeyPanel` 补齐防重入与卸载守卫；引用分发映射 `'influencer'` → `'omnimux-influencer'`。
- `omnimux-influencer`（10 工具不变）：修复 `asset-sync.js` 缺失 `existsSync` 导入导致的 `ReferenceError` 并改为异步 `fs/promises` `access` 与 UUID 文件名；将对话交接文件从易淘汰 `cacheDir` 迁至持久 `outputsDir`（`/omnimux/influencer/outputs/:name`）并强制类型匹配与单 FD `O_NOFOLLOW` 流式服务；`media-security.js` 补齐 `O_NOFOLLOW` 与常规文件校验；`InfluencerStage.jsx` 校验交接本地路径、补齐 `absolutePath` 与视频 `MP4` 默认扩展名、消除回退双投递并将 `openEmbedded` 加载态与并发守卫前移至配置拉取前。

## 假设

1. 全部 6 个插件既有 Agent 工具定义与参数/返回 schema 均保持不变（`omnimux-social` 15、`omnimux-market` 15、`omnimux-bots` 29、`omnimux-browser` 27、`omnimux` 57、`omnimux-influencer` 10）。
2. 所有异常与拒绝分支保持显式报错或结构化状态，不引入静默回退或吞错 `try/catch`。
3. 宿主端新增文件检查与读盘链路使用异步 `fs/promises` 与单 FD/符号链接校验，避免主线程阻塞与路径越界。
4. 界面反馈遵守 Show, Don't Tell：不在控件已呈现状态时弹出冗余成功 Toast，产品界面文案不使用中点分隔符。

## 证伪方式

- **`omnimux-social`**：若伪造 `.mp4` 扩展名的 HTML/文本载荷仍能通过 `stageMedia`、若切页返回后同步/设备批处理丢失进行中状态或可重复并发触发、或若发布草稿刷新后丢失，则对应项证伪。
- **`omnimux-market`**：若并发调用同 slug `installSkill`/`uninstallSkill` 触发竞态删除报错、若切页返回后插件安装进度丢失或无法取消、若分块无 `content-length` 超限流未中止、或若符号链接可写入头像缓存目录，则对应项证伪。
- **`omnimux-bots`**：若并发 `POST /memory/tidy` 触发两次辅助模型调用或 `GET /memory` 未返回 `tidying: true`、若整理中锁住新增/编辑/置顶按钮、若 `readAttachmentBytes` 放行符号链接/超大/非图片文件、或若群聊草稿刷新丢失，则对应项证伪。
- **`omnimux-browser`**：若配对批准后 `persistSettings` 慢于 1 秒导致再次轮询并广播 `expired`、若侧栏 `PAGE_CONTEXT_UPDATE` 接收 `blob:`/`javascript:` URL、若失败图片芯片保持已点亮、或若发送后残留跨会话视频引用，则对应项证伪。
- **`omnimux` 核心设置**：若保存 FFmpeg 或提供商配置时「重新检查」按钮转圈或锁定 CLI 页签、若重挂时 `updatingIds` / `409 update-in-progress` 误报失败、或若 OAuth 启动/轮询无防双击或无限重试，则对应项证伪。
- **`omnimux-influencer`**：若 `saveTypedAsset` 未返回 `filesAttached: true` 且 `files` 为空时抛出 `ReferenceError: existsSync is not defined`、若缓存淘汰导致对话交接文件丢失、若类型不匹配未返回 `415`、若符号链接可通过 `/outputs/:name` 读取、或若回退投递双发附件，则对应项证伪。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在不破坏 6 个插件既有 Agent 工具 schema 与既有同步 API 默契约的前提下，统一补齐异步任务恢复、单飞去重/取消、UI 操作状态隔离、引用来源映射与受管本地持久化安全边界；安全校验遵循 `plugins/docs/contracts/plugin-security-boundaries.md`。

### 对标 1：glanderness/BeefTV（分层职责与错误处理）

- 来源：glanderness/BeefTV
- 固定版本：e13263c948fbbada3724442fc2c9ee6aaea6cfa2
- 证据引用：https://github.com/glanderness/BeefTV/blob/e13263c948fbbada3724442fc2c9ee6aaea6cfa2/AGENTS.md
- 证据等级：source-read
- 许可证核验：仅参考公开工程规范中的分层职责与显式错误处理约束，未复制任何代码或资产
- 借鉴点：在既有插件 Store、Service、路由与组件边界内就地补齐单飞锁、取消信号、状态隔离与安全校验（`media-store.js`、`memory-tidy.js`、`install.ts`、`pairing.ts`、`FfmpegSettingsSection.jsx`、`asset-sync.js`、`gateway-service.js`），不新造跨插件中心化调度框架
- 不采用及原因：不引入全局统一任务数据库或跨插件总线重构，降低对现有 6 个插件独立部署与测试夹具的耦合风险
- 反面样本或已知限制：单纯依赖规范文档无法拦截竞态与回归，须搭配自动化回归测试与撤回验证证明

### 对标 2：glanderness/BeefTV（请求异常与取消分支测试）

- 来源：glanderness/BeefTV
- 固定版本：ff18f0d0afaa225ea13b25c4f04880f7b7124cdd
- 证据引用：https://github.com/glanderness/BeefTV/blob/ff18f0d0afaa225ea13b25c4f04880f7b7124cdd/web/test/api-request.test.ts
- 证据等级：source-read
- 许可证核验：仅借鉴异步成功、失败、取消与并发分支的测试组织方式，未复制任何代码或资产
- 借鉴点：为伪造媒体拒收、并发单飞、配对轮询竞态、按钮加载态隔离、回退附件分支与超限流截断逐项编写确定性自动回归测试并附撤回验证
- 不采用及原因：不在本仓迁移外部测试框架，沿用各插件既有的 `node --test` 与 `vitest` 运行器
- 反面样本或已知限制：离线单测与本地 HTML 演示无法替代真实宿主与远端网关/模型联调验收，交付记录须显式区分证据层级

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 改动行数最少 | 仍保留伪造魔数入库、并发竞态、`existsSync` 崩溃、易淘汰缓存丢交接文件与配对误报过期 | 切页重挂、缓存清理、并发安装或伪造文件上传时依然失败 | 放弃 |
| 方案 B（在既有插件架构内统一收敛单飞、取消、恢复、状态隔离与安全持久化） | 零破坏工具 schema，一次补齐 6 个插件的并发/恢复/持久化缺陷与回归门禁 | 改动覆盖 6 个插件与 89 个文件，需分 3 路严格按目录隔离实现并全量复测 | 若现有夹具依赖旧占位字节或旧乐观 UI 假设，需同步更新夹具并显式申报旧标准变更 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若改动导致任意既有 Agent 工具 schema 变更、任意插件核心回归失败、或 6 组撤回验证中任一组未能复现对应故障。
- 最小实验：按 3 个互不重叠的工作域分别构建与全量单测，完成 6 组撤回→失败→恢复→通过真实证明，并通过根级 `build:all`、`bundle-lock.mjs --check` 与 `prepush:check --strict-research` 19/19 门禁。
- 原创与许可证声明：本批次全部代码均为原创实现，未复制第三方代码、图标或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-social/src/publish/orchestrator.test.js` :: `stages content-addressed media by SHA-256 and blocks symlinks`
  - 理由：`stageMedia` 新增真实魔数校验（`sniffSafeMedia`），原测试使用纯文本占位字节 `'fake-mp4-header-bytes-1234'`，现改为合法最小 MP4 `ftyp` 文件头字节以继续测试内容寻址与符号链接拦截。
- `plugins/plugins/omnimux-social/src/publish/media-upload-preview.test.js` :: `enforces fail-closed auth (503/401), local write guard (403), security headers, Byte Range 206/416, and attachment downgrade`
  - 理由：历史非魔数附件降级夹具改为直接写入存量对象/索引目录，不再经 `stageMedia` 注入非法字节，并新增 `stageMedia` 拒收伪造 HTML `.mp4` 与忽略调用方 `mimeType`/`kind` 覆盖的断言。
- `plugins/plugins/omnimux-market/tests/e2e/expert-market-avatars.spec.js` :: `E2E 专家市场卡片头像渲染：10 位 SOP 电商专家均以确定性像素小人展示、无 Topview 残留且默认可聘用`
  - 理由：远程头像统一改走本地图标代理路由 `/omnimux-market/icon?url=...`（复用磁盘缓存与 SSRF/魔数校验），断言由裸远端 URL 更新为 `plazaUtils.resolveIconSrc(custom.avatar)` 代理地址。
- `plugins/plugins/omnimux-browser/extension/tests/twitter-copilot-interactive.spec.ts` :: `Twitter Copilot Interactive Suite > MediaSnifferBar component > shows floating preview when hovering over an already active chip and closes on mouse leave`
  - 理由：移除图片芯片点击即乐观标亮行为，悬浮预览已激活芯片用例改为传入已确认的 `attachedIds: new Set(['m2'])`。

## 回归验证

### `omnimux-social` `stageMedia` 校验真实魔数并拒绝伪造 `.mp4` 载荷

- 输入范围：携带 `.mp4` 扩展名与调用方 `mimeType: 'video/mp4'` 覆盖的伪造 HTML/脚本文本字节，以及真实 PNG 字节配合错误 `mimeType`/`kind` 覆盖。
- 性质：`stageMedia` 必须拒绝非白名单魔数载荷并抛出 `SocialError('media-unsupported')`，对合法文件以嗅探得到的 `ext`/`kind`/`mimeType` 落盘返回。
- 属性用例：`plugins/plugins/omnimux-social/src/publish/media-upload-preview.test.js`
- 撤回后失败：临时绕过 `src/publish/media-store.js` 中 `sniffSafeMedia(bytes)` 校验并执行 `node --test src/publish/media-upload-preview.test.js`，断言失败（`AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value: assert.ok(spoofedStage instanceof SocialError)`，退出码 1）。
- 恢复后通过：恢复校验后重跑同一命令，3/3 全部通过，退出码 0；全量 `omnimux-social` 测试 429/429 通过。

### `omnimux-bots` `memory-tidy` 同作用域并发单飞去重与 `memoryView.tidying` 暴露

- 输入范围：同一记忆作用域下并发发起两次 `POST /memory/tidy`，并在首个辅助模型调用挂起期间查询 `GET /memory`。
- 性质：同一作用域并发整理仅触发一次 `botShot`，期间 `memoryView.tidying === true`，结束后收敛为 `false`。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/memory.test.js`
- 撤回后失败：临时移除 `activeTidies` 单飞锁并令 `isTidying` 返回 `false`，执行 `node --test --test-name-pattern="concurrent POST /memory/tidy" src/host/memory.test.js`，断言失败（`AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: false !== true`，退出码 1）。
- 恢复后通过：恢复单飞锁与 `isTidying` 后重跑同一命令，1/1 通过，退出码 0；全量 `omnimux-bots` 测试 887/887 通过。

### `omnimux-market` `installSkill` / `uninstallSkill` 按 slug 单飞串行锁

- 输入范围：针对同一技能 slug `singleflight-demo` 在安装挂起屏障下并发发起两次 `installSkill` 与一次 `uninstallSkill`。
- 性质：同操作共享单次执行飞行，跨操作严格串行等待，避免竞态删除报错。
- 属性用例：`plugins/plugins/omnimux-market/src/tests/batch3-p2-regressions.test.ts`
- 撤回后失败：临时旁路 `src/install.ts` 中 `runWithSkillLock` 并执行 `npm run build && node --test lib/tests/batch3-p2-regressions.test.js`，断言失败（`Error: 未安装或不含 SKILL.md: singleflight-demo`，退出码 1）。
- 恢复后通过：恢复 `runWithSkillLock` 后重跑同一命令，5/5 通过，退出码 0；全量 `omnimux-market` 测试 1174/1174 通过（1 skipped）。

### `omnimux-browser` 配对批准后轮询并发竞态不再误报 `expired`

- 输入范围：`/ext/pair/status` 返回 `approved` 并立即消费令牌，随后 `persistSettings` 异步耗时超过 1 秒。
- 性质：轮询回调必须具备 `pollInFlight` 互斥且在 `await persistSettings(...)` 前先调用 `stopPairing()`，不得发出第二次轮询或广播 `expired`。
- 属性用例：`plugins/plugins/omnimux-browser/extension/tests/pairing-poll-race.spec.ts`
- 撤回后失败：临时移除 `pollInFlight` 并将 `stopPairing()` 移回 `await persistSettings(...)` 之后，执行 `corepack pnpm --dir extension exec vitest run tests/pairing-poll-race.spec.ts`，断言失败（`AssertionError: expected 2 to be 1`，退出码 1）。
- 恢复后通过：恢复代码后重跑 `typecheck && build && test`，服务端 415/415、node 64/64、扩展 193 文件 1965/1965（1 expected fail）全部通过，退出码 0。

### `omnimux` `FfmpegSettingsSection` 保存操作加载态隔离

- 输入范围：挂载 `FfmpegSettingsSection`，触发 `saveFfmpegSettings` 并保持其 Promise 挂起，检查「保存」与「重新检查」按钮状态。
- 性质：只有当前点击的「保存」按钮呈现加载态，「重新检查」按钮不得转圈或切换为「检查中…」。
- 属性用例：`plugins/plugins/omnimux/src/client/FfmpegSettingsSection.async.test.js`
- 撤回后失败：临时将「重新检查」按钮改回绑定共享 `busy` 并执行 `node --test src/client/FfmpegSettingsSection.async.test.js`，断言失败（`AssertionError [ERR_ASSERTION]: Recheck label must not switch to detectingShort while saving`，退出码 1）。
- 恢复后通过：恢复 `activeAction === 'detect'` 后重跑同一命令，1/1 通过，退出码 0；原 `FfmpegSettingsSection.test.js` 保持未改且全绿。

### `omnimux-influencer` `asset-sync.js` 回退 `attachFiles` 异步存在性校验

- 输入范围：`assetLibrary.saveTypedAsset` 返回 `{ asset: { id, files: [] }, filesAttached: false }`，触发回退 `attachFiles` 分支。
- 性质：不得抛出未导入 `existsSync` 的 `ReferenceError`，改用异步 `fs/promises` `access` 确认缓存文件存在后成功挂载。
- 属性用例：`plugins/plugins/omnimux-influencer/src/asset-sync.test.js`
- 撤回后失败：临时将第 365 行改回无导入的 `existsSync(localPath)` 并执行 `node --test src/asset-sync.test.js`，断言失败（`ReferenceError: existsSync is not defined`，退出码 1）。
- 恢复后通过：恢复异步 `access(localPath)` 后重跑同一命令，2/2 通过，退出码 0；全量 `omnimux-influencer` 测试 9/9 通过。
