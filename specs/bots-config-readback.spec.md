# Bot 完整配置回读与单 Bot 完整详情查询 (#1495)

- Issue：[#1495](https://github.com/omnimux-ai/omnimux-client/issues/1495)
- 目标：在保持 29 项 `omnimux_bot_*` 工具清单与存储 Schema 不变的前提下，补齐 `omnimux_bot_create` / `omnimux_bot_update` / `omnimux_bot_group_create` / `omnimux_bot_group_update` 的已生效配置回执，并在 `omnimux_bot_list({ bot })` 与新增只读路由 `GET /omnimux/bots/bots/:id` 中复用同一领域投影返回完整字段与未截断岗位指令。

## 假设

1. 新增零副作用领域投影模块 `src/host/bot-readback.js`，同时服务于 `tools.js`、`groups-tools.js` 与 `http/rosterRoutes.js`，可在不改存储 Schema 与不增加工具数量的前提下消除重复二次核验，并保证双面投影一致。
2. 保留全量 `omnimux_bot_list`（无 `bot` 参数）的紧凑单行摘要，仅在单 Bot 查询（`omnimux_bot_list({ bot })`）返回完整字段与未截断 `instructions`，既解决审计截断问题又避免撑爆上下文。
3. 在 `omnimux_bot_create` 与 `omnimux_bot_update` 回执第 1 行严格保留既有句式，从第 2 行起输出已生效配置摘要，并将 `BotToolViews.jsx` 的 ID 正则改为仅匹配首行，可完整兼容既有工具卡解析与历史测试。
4. 在他人隐私 Bot 上，`omnimux_bot_list({ bot })` 继续严格脱敏，仅返回名称、编号、可选角色与隐私占位提示，不泄露指令、目录、分组或群聊列表。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --dir plugins --filter omnimux-bots test`、`corepack pnpm --dir plugins run verify:tools` 或 `corepack pnpm --dir plugins run test:agent-tools` 任一失败，则功能、兼容或工具预算假设不成立。
2. 若多行 `omnimux_bot_create` 回执导致 `BotToolViews.jsx` 无法解析 `botId` 或丢失「打开」按钮，则回执兼容假设不成立。
3. 若他人调用 `omnimux_bot_list({ bot: '<private>' })` 泄露了 `instructions`、`workDir`、`extraDirs`、`section` 或 `groups` 任一字段，则隐私隔离假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：仅增强 `plugins/plugins/omnimux-bots` 的 Bot/群聊写入回执、单 Bot 读取投影与只读 `GET /omnimux/bots/bots/:id` 路由，并适配 `BotToolViews.jsx` 首行解析；不新增工具（保持 29 项），不修改数据库 Schema，不改动 `app/` 或 `app/deepseek-harness/`。

### 对标 1：stablyai/orca

- 来源：stablyai/orca（MIT 开源项目）
- 固定版本：42cdd4c72
- 证据引用：https://github.com/stablyai/orca/blob/42cdd4c72/src/main/runtime/rpc/methods/bots-update.ts ; https://github.com/stablyai/orca/blob/42cdd4c72/src/main/runtime/rpc/methods/bot-groups.ts ; https://github.com/stablyai/orca/blob/42cdd4c72/src/shared/bot-roster.ts
- 证据等级：source-read
- 许可证核验：MIT 许可（仅借鉴管理侧完整回执与名册摘要分离的设计思路，未复制任何代码或文案）。
- 借鉴点：管理端写入（创建/更新 Bot 与群聊）一次返回完整生效配置，避免调用方二次查询；团队名册列表保持紧凑摘要以节省上下文；全文配置始终存在无截断读取入口。
- 不采用及原因：Orca 将岗位说明存为独立 `SOUL.md` 文件并依赖文件系统直读，而 OmniMux 将配置集中持久化于 `storageDomain`，直接通过 `omnimux_bot_list({ bot })` 与 `GET /omnimux/bots/bots/:id` 返回全文更符合单源状态机契约。
- 反面样本或已知限制：Orca 的 `bot list` 在协作侧同样截断 `specialty` 到 120 字符，若不提供按单 Bot 查询完整详情入口，在无本地文件读权限的受限会话中仍无法核验全文。

### 对标 2：omnimux-ai/omnimux-client 现状基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：2c302732a
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/2c302732a/plugins/plugins/omnimux-bots/src/host/tools.js ; https://github.com/omnimux-ai/omnimux-client/blob/2c302732a/plugins/plugins/omnimux-bots/src/host/groups-tools.js ; https://github.com/omnimux-ai/omnimux-client/blob/2c302732a/plugins/plugins/omnimux-bots/src/client/BotToolViews.jsx
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓既有实现，原位增量演进）。
- 借鉴点：复用既有 `omnimux_bot_list` 隐私 Bot 脱敏占位、`omnimux_bot_create` 首行格式及 `CREATE_RECEIPT_ID_RE` 工具卡关联机制，避免破坏旧调用方与卡片渲染。
- 不采用及原因：维持 `tools.js` 中 `omnimux_bot_create` / `update` 仅返回名称与 ID、`omnimux_bot_list({ bot })` 复读截断单行以及缺少 `GET /omnimux/bots/bots/:id` 的现状会持续迫使 Agent 反复核验且无法审计完整岗位指令。
- 反面样本或已知限制：现有 `BotToolViews.jsx` 的 `CREATE_RECEIPT_ID_RE` 锚定字符串末尾 `\s*$`，直接改为多行文本而不同步调整为首行匹配会导致卡片无法解析 `botId` 并丢失「打开」按钮。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 零代码变动 | 每次建队与改配后必须二次调用 `omnimux_bot_list`，且 `instructions` 始终被截断在首行 100 字符内，无法核验分组与完整指令 | 创建 6 个 Bot 后需额外多轮查询，仍无法确认长岗位指令是否完整生效 | 放弃 |
| 方案 B（推荐方案：共享投影模块 + 首行兼容多行回执 + 单 Bot 全量详情 + 群回执补齐） | 一次写入即验证全部生效字段，单 Bot 详情无截断可读，HTTP 与 Tool 同源，隐私脱敏与工具数 29 保持不变 | 需同步更新 `BotToolViews.jsx` 解析首行并验证多行回执兼容 | 若未来工具返回改用结构化 JSON 对象，需另立破坏性版本迁移方案；当前保持向后兼容文本回执 | 采用 |

### 证伪条件与最小验证

- 推翻条件：既有 `omnimux-bots` 单测、`BotToolViews.test.js`、`verify:tools` 或 `test:agent-tools` 失败，或隐私 Bot 详情对他人发生字段泄露。
- 最小实验：完成 `bot-readback.js`、`tools.js`、`groups-tools.js`、`rosterRoutes.js` 与 `BotToolViews.jsx` 修改后运行全量 `omnimux-bots` 测试与双向撤回/恢复验证。
- 原创与许可证声明：全部新增与修改文件均为本仓原创编写（AGPL-3.0），未复制第三方代码或资产。

## 回归验证

### 单 Bot 完整配置回读与写入回执

- 输入范围：创建/更新带多行长岗位指令（含尾部哨兵标记）、分组、模型与思考强度的普通 Bot 与隐私 Bot，创建并更新带公告与分组的群聊，分别经 `omnimux_bot_list`（无参/单 Bot）、`omnimux_bot_create`、`omnimux_bot_update`、`omnimux_bot_group_create`/`update` 及 HTTP `GET /omnimux/bots/bots/:id`（含大小写与首尾空格名称匹配）读取。
- 性质：无参列表保持紧凑截断；单 Bot 查询与 HTTP 同源返回完整未截断指令与群成员角色；隐私 Bot 对其他 Bot 继续严格脱敏。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/bot-readback.test.js`
- 撤回后失败：临时将 `src/host/tools.js` 中 `isSingleLookup` 分支退回 `formatBotLine(target, owner.bot.id, state)`，执行 `node --test plugins/plugins/omnimux-bots/src/host/bot-readback.test.js` 退出码 `1`，`AssertionError`: `Section: "Ops Team" [sec-...]` 未命中且返回单行截断摘要。
- 恢复后通过：恢复 `formatBotDetailBlock` 后重跑同一命令退出码 `0`（`pass 1 / fail 0`）。

### 多行创建回执卡片首行解析

- 输入范围：在 `BotToolView` 传入不匹配的 `argsRaw.name`（`"旧名称"`）与带前导换行的多行 `omnimux_bot_create` 创建回执文本。
- 性质：卡片仅凭回执首行解析出目标 `bot-b` ID 并正确渲染对应颜色与「打开」操作按钮，不被 `name` 回退掩盖。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/BotToolViews.test.js`
- 撤回后失败：临时将 `src/client/BotToolViews.jsx` 的 `firstLine` 退回 `.trim()`，执行 `node --test plugins/plugins/omnimux-bots/src/client/BotToolViews.test.js` 退出码 `1`，未能解析 `bot-b`（`data-color="green"` 未匹配 `/data-color="tangerine"/`）。
- 恢复后通过：恢复 `.trimStart().split(/\r?\n/, 1)[0].trim()` 后重跑同一命令退出码 `0`（`pass 4 / fail 0`）。
