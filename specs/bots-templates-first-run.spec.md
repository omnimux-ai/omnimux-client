# 规格：Bots 场景模板库与首次启动动态引导

## 背景与目标

当前 `plugins/plugins/omnimux-bots/` 的新建流程延续单页空白表单，用户在创建前需要自行撰写角色短标与完整指令，并且工作目录、模型、思考强度、预设、权限、附加目录与分组等字段集中平铺；若不手动填写初始简报，新建后的 Bot 打开为空白聊天窗口，缺乏破冰引导与默认安全边界。

本规格将 Orca 的场景模板体系与首次启动动态引导（First Run）吸收进 `plugins/plugins/omnimux-bots/`，同时保持零修改只读子模块 `app/deepseek-harness/`、不破坏既有侧边栏 `+` 菜单项与单元测试契约：

1. **OmniMux 专属场景模板库（8 套模板，4 大类）**：通过「盯什么 / 做什么 / 何时汇报」与两行真实输出样例降低新建门槛，点选后预填名称、角色、几何头像、主题色、统一定位描述与默认只读起步约定。
2. **精简预填新建弹窗**：新建首屏聚焦模板来源、名称与角色、头像、定位与指令、工作目录、模型和默认只读起步开关，其余低频参数收进可折叠「高级配置」。
3. **首次启动动态引导（First Run）与三步启动卡**：新 Bot 首轮通过动态上下文注入「一句话破冰问候、首轮交付真实小结果、自动沉淀人设并退出首轮引导」规则，首屏配套可视化三步启动卡（创建 Bot、准备会话与模型、发出首句问候），失败时支持原位一键重试。

### 非目标

- 不引入 Orca 的本地隐藏文件夹与全套命令行交互模型，继续沿用 OmniMux 既有插件工具与面板交互。
- 不在本期改造主 Bot 工具创建行为（聊天内「新建 Bot 提议卡」留待后续阶段）。
- 不在本期为模板附带自动激活的后台定时任务（待后续与定时任务模块联动）。
- 绝不修改 `app/deepseek-harness/` 源码或子模块。

## 接口与行为契约

### 1. 场景模板目录（`plugins/plugins/omnimux-bots/src/templates.js`）

共享纯 JS 模块（前后端共用，无运行时依赖），内置 4 大类共 8 套模板：

| 分类 | 模板 ID | 名称 | 角色短标 | 头像 DNA | 主题色 | 默认只读起步 |
| --- | --- | --- | --- | --- | --- | --- |
| 创作选题 (`creative`) | `viral-script-editor` | 爆款脚本编导 | 脚本编导 | `g1:flame.headphones.none.focus` | `orange` | 是 |
| 创作选题 (`creative`) | `visual-art-director` | 视觉美术指导 | 美术指导 | `g1:cloud.sprout.scarf.sparkle` | `violet` | 是 |
| 社媒增长 (`social`) | `social-content-ops` | 社媒内容运营 | 社媒运营 | `g1:cat.antenna.none.curious` | `sky` | 是 |
| 社媒增长 (`social`) | `competitor-radar` | 竞品与爆款雷达 | 情报分析 | `g1:mecha.visor.none.focus` | `cyan` | 是 |
| 电商选品 (`commerce`) | `product-listing-copy` | 商品卖点与详情策划 | 电商策划 | `g1:chubby.glasses.bowtie.happy` | `green` | 是 |
| 电商选品 (`commerce`) | `store-review-analyst` | 评论口碑复盘官 | 口碑分析 | `g1:octo.none.stripe.curious` | `rose` | 是 |
| 研发效率 (`engineering`) | `repo-code-reviewer` | 代码评审与排障助手 | 代码评审 | `g1:horn.visor.cape.focus` | `cobalt` | 是 |
| 研发效率 (`engineering`) | `daily-brief-assistant` | 每日进度与待办整理 | 进度助理 | `g1:classic.halo.none.pill` | `blue` | 是 |

每套模板包含字段：`id`、`category`、`name`、`role`、`line`、`firstChat`、`avatar`、`color`、`watches`、`does`、`reports`、`example`（两行真实输出预览）、`readOnlyDefault`（默认 `true`），并提供以下纯函数：

- `buildTemplateInstructions(template, { readOnlyStart })`：将 `watches`、`does`、`reports` 合成自然段落，并在 `readOnlyStart` 为 `true` 时附加 `## 边界约定`（先只读观察与输出草稿，未经确认不执行外部发布、修改生产状态或触发高成本付费生成）。
- `dedupeBotName(baseName, existingBots)`：与现有 Bot 名忽略大小写比对，重名时追加空格与序号（例如 `爆款脚本编导 2`）。
- `filterBotTemplates({ category, query })`：按分类与关键词实时过滤模板。
- `templateKickoffText(template)`：生成来自该模板时的首轮合成启动文本（不含敏感信息与多余导览）。

### 2. 新建入口与弹窗交互契约

- 侧边栏 `+` 菜单保持既有 4 项精确不变：`['新建 Bot', '新建群聊', '新建分组', '团队设置']`，确保兼容既有侧边栏对齐测试。
- 空态引导卡（`totalEntries === 0`）新增「从模板新建」入口，与「创建默认主 Bot」「自定义创建」并列。
- `BotFormDialog` 在新建模式顶部增加精简「从场景模板选择」入口条，点击后打开 `BotTemplatesDialog`。
- `BotTemplatesDialog` 采用无底栏左右双栏布局（顶栏左侧标题，右侧「空白新建」加分割线和关闭按钮）：
  - 左侧：打开自动聚焦搜索框（`/` 快捷聚焦，有搜索词时 `Esc` 先清空再关闭），4 字分类筛选芯片（「全部」加 4 大类），粘性分类标题，列表行不重复展示角色胶囊，选中/悬停/聚焦行尾部露出快捷「使用」按钮，支持双击以及上下方向键切换、回车确认；
  - 右侧：固定头部（滚动出现底分割线）含头像、名称与唯一角色徽章、分类、简介以及紧贴简介下方的「使用此模板」主按钮；下方滚动区依次为迷你对话输出预览卡（「在对话中」加两行真实样例）、「首次对话会做什么」、「职责摘要」（盯什么/做什么/何时汇报）与克制的只读起步提示；
  - 容器窄于 `840px`（含 `390px` 窄屏）时改为列表原地钻取详情，顶部提供「返回全部模板」按钮。
- 选择模板后回到 `BotFormDialog` 并预填去重名称、角色短标、头像 DNA、主题色、可编辑定位描述与「默认只读起步」开关（默认开启，切换后即时同步边界约定预览）。
- `BotFormDialog` 新建模式顶部模板来源条改为中性轻底，默认工作区模式下「工作目录」与「模型」并排显示并收紧间距，确保在 1366×786 高度下「设为团队主 Bot」和「默认只读起步」开关均位于首屏折线上方；低频参数保持收在可折叠「高级配置」中。

### 3. 首次启动引导（First Run）与状态契约

- **持久化状态扩展（`src/host/state.js`，向后兼容可选字段）**：
  - `bot.templateId`：可选字符串，记录来源模板 ID。
  - `bot.firstRun`：可选布尔值，标记是否处于首轮动态引导态。
  - `bot.firstRunKickoff`：可选对象 `{ status: 'pending' | 'sent' | 'failed', error?, requestId?, updatedAt }`。
- **动作与路由扩展（`src/host/roster.js`、`src/host/http/rosterRoutes.js`）**：
  - `createBot` 新增可选参数 `templateId`、`firstRun`、`readOnlyStart`。
  - **向后兼容守卫**：仅当 `input.firstRun === true` 或传入 `input.templateId` 时启用 `firstRun` 并自动投递首条合成问候消息（全部 UI 创建入口显式传 `firstRun: true`）；既有无界面单测中裸调 `roster.createBot({ name, workspaceId })` 不额外触发 `deliverMessage`。
  - 新增 `retryKickoff` 动作及 HTTP 路由 `POST /omnimux/bots/bots/:id/kickoff-retry`（复用既有鉴权与序列化锁），用于启动卡失败后原位重新发送首条启动消息。
- **动态系统提示词注入（`src/host/prompt.js`）**：
  - 通过 `ctx.systemPrompt.context`（`order: 10310`，`interpolate: false`）注册 `omnimux-bot-first-run`，绝不改写静态 `systemPrompt.section` 公共前缀，保障跨 Bot 提示词缓存命中率。
  - 仅在 `owner.foreground === true && owner.bot.firstRun === true` 时注入（群聊与后台任务会话不注入）。
  - 引导规则核心约束：
    1. 收到首条合成启动信号时：不调用任何工具、不读取文件、不复读自己的名称/角色/模板简介、不罗列能力菜单；只用一句话简短问候并以一个聚焦问题结尾（例如询问先从哪件具体任务开始）。
    2. 收到用户第一条消息后：若缺少关键对象（如项目、账号、商品链接或频道），只追问那 1 个问题；否则直接在默认只读或草稿边界内完成 1 件真实小事并展示简洁结果。
    3. 交付首件小结果后，调用 `omnimux_bot_update`（不传 `bot_id` 更新自己）将共识沉淀到 `instructions`（保留已有 `## 边界约定` 只读段落），并用一句话告知用户已保存且随时可改。
    4. 禁止主动做功能导览，禁止反问「希望我以后怎么汇报」等空泛元问题。
- **自动退出 `firstRun`**：
  - 监听 `session/event` 中前景会话的 `turn/end`：通过 `source: { kind: BOTS_SOURCE_KIND, role: 'kickoff' }` 区分合成启动回合与用户首次真实消息回合。
  - 当用户首次消息对应的回合以非错误、非取消状态结束时，将 `bot.firstRun` 置为 `false` 并持久化；后续对话不再注入 `omnimux-bot-first-run`。
- **首屏附着式启动条（`FirstRunBootCard`）**：
  - `.omx-task-dock` 对齐宿主 `--dsh-composer-card-max-width` 与 `--dsh-composer-side-clearance`，在仅渲染首次启动态时以 `calc(100% - 40px)` 内收贴合于输入框上方（`border-radius: 16px 16px 0 0` 并下嵌接缝），去掉重复头像、模板名徽章与紫色「准备中」胶囊。
  - 准备态采用单行三步中性细线圆勾与正圆加载环（`corner-shape: round`）：「创建完成」「会话就绪」「正在发出首句问候」；窄屏（`<= 600px`）自动改为竖排。
  - 失败态展示简洁告警图标、脱敏原因与右侧主按钮「重新尝试」调用 `retryKickoff`。
  - 开场问候发出并结束生成后，彻底隐藏启动条，不再在输入框上方挂载常驻提示横幅（`firstRun: true` 仍由宿主维持至用户发送并完成首条真实消息）。

### 4. 视觉与文案规范

- 严格遵循 `DESIGN.md` v3.0 与宿主 `--dsw-alias-*` / `--dsw-specific-*` Token，复用 `dsh-ui-kit` 组件（无裸 `<button>` 违规）。
- 所有弹窗与浮层使用实心底色，禁止在浮层上使用 `backdrop-filter`。
- 产品界面与对外文案禁用中点（U+00B7）、冗余解释旁注与无价值装饰角标，覆盖亮暗双主题与 `390px` 窄屏无横向溢出。

## 验证与证据计划

1. **阶段一（当前阶段）**：落盘本规格与可交互 HTML 演示 `ui-demo/bots-templates-first-run-demo.html`，在 `ego-browser` 中核验亮暗双主题、模板筛选与预填新建、首次启动正常/失败重试/首轮沉淀闭环及 `390px` 窄屏无溢出，内联提交 4 张截图供人工确认后再进入正式编码。
2. **阶段二（确认后实施）**：
   - `templates.test.js`：8 套模板字段合法性（头像 DNA 与颜色白名单校验）、去重命名、分类搜索过滤、只读边界拼装单测。
   - `roster.test.js` 与 `first-run.test.js`：`firstRun` 向后兼容守卫、`systemPrompt.context` 仅前景首轮激活、合成 kickoff 回合不退出首轮、用户首回合成功完成后自动退出 `firstRun`、`retryKickoff` 状态流转与鉴权测试。
   - 组件与浏览器端到端回归：模板库筛选与窄屏钻取、模板预填表单与只读开关、三步启动卡正常/失败重试、既有 `sidebar-1to1-align.e2e.test.js` 回归与 `scan-ui-gates.test.mjs`。
   - 构建与门禁：`build`、`verify:dsw-tokens`、`guard:popover`、`prepush:check`。

## 验收标准

- [ ] `app/deepseek-harness/` 保持零改动，全部改动收敛在 `plugins/plugins/omnimux-bots/`。
- [ ] 侧边栏 `+` 菜单保持既有 4 项顺序与名称不变；空态引导卡提供「从模板新建」。
- [ ] 内置 4 大类共 8 套 OmniMux 场景模板，均展示三要素、两行输出预览与默认只读起步提示，且头像 DNA 与颜色通过现有校验。
- [ ] 模板预填新建弹窗支持改名（含重名提示）、编辑定位文本、开关默认只读起步与折叠展开高级配置。
- [ ] 首次启动动态规则通过 `systemPrompt.context` 注入，不污染静态前缀、不进入群聊或后台任务；用户首回合正常完成后自动关闭 `firstRun`。
- [ ] 三步启动卡正确呈现准备进度与失败原位重试。
- [ ] 既有无 `firstRun`/`templateId` 的单测和工具创建路径行为保持兼容。
- [ ] 亮暗双主题与 `390px` 窄屏布局无横向溢出、文字截断或中点符号。

## 假设

假设 `ctx.systemPrompt.context({ name, order, interpolate: false, text })` 在运行时每回合动态求值并支持按会话 ID 返回空串撤下上下文（本仓 `omnimux-bots/src/host/memory-recall.js` 与 `omnimux/src/session/task-anchor.js` 已验证该契约）；同时假设既有 `deliverMessage` 支持携带 `source: { kind: BOTS_SOURCE_KIND, role: 'kickoff' }` 以区分合成开场回合与用户首次发言回合。

## 证伪方式

如果出现以下任一结果即证伪上述假设：1) `firstRun` 动态规则改写了静态 `systemPrompt.section` 导致跨 Bot 缓存前缀失效；2) 合成 kickoff 回合结束就把 `firstRun` 误置为 `false`，导致用户第一条消息失去引导；3) 无 `firstRun`/`templateId` 的旧单测调用触发多余开场消息；4) 群聊或后台任务会话意外收到 `omnimux-bot-first-run` 提示词；5) `390px` 窄屏下模板库或新建窗出现横向溢出或无法钻取详情。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：为 `plugins/plugins/omnimux-bots/` 引入场景模板库、精简预填新建窗、持久化 `firstRun` 生命周期、`systemPrompt.context` 动态首轮引导及三步启动卡（涉及 Bot 状态 Schema 与 HTTP 动作扩展），零修改 `app/deepseek-harness/`。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：42cdd4c72
- 证据引用：`src/shared/bots/bot-templates.ts`、`src/shared/bots/bot-proposal.ts`、`src/main/bots/bot-preamble.ts`（`FIRST_RUN_RULES`）、`src/main/bots/bot-first-run.ts`、`src/renderer/src/components/bots/templates/BotTemplatesDialog.tsx`、`src/renderer/src/components/bots/BotFirstScreen.tsx`
- 证据等级：source-read
- 许可证核验：MIT 许可证，仅吸收交互结构、引导原则与状态机边界，未复制第三方代码、文案或视觉资产
- 借鉴点：场景模板采用「盯什么 / 做什么 / 何时汇报」加两行输出预览；新建时默认注入只读起步红线；首轮规则独立临时发送，禁止复读与功能导览，先交付一件真实小事再反写人设并自动退出；新建打开后呈现三步启动进度与失败重试入口。
- 不采用及原因：不照搬本地隐藏目录加全套 CLI 交互模型（OmniMux 基于插件工具与共享工作区运行，直接走面板与结构化工具更清晰）；不在本期默认创建后台定时任务，避免冷启动时引入跨模块调度耦合。
- 反面样本或已知限制：Orca 首轮提示词正文仍依赖固定英文占位文案且模板数量达 24 套，在首次建 Bot 场景中易出现信息密度偏高；OmniMux 先收敛到 8 套高频创作与运营模板，并用中英文双语词条与折叠高级项控制认知负担。

### 对标 2：Fei-Craft/DS-Bot

- 来源：Fei-Craft/DS-Bot
- 固定版本：v0.4.15（e818174f1）
- 证据引用：`ds-bot/src/client/create-bot.js`、`ds-bot/src/host/prompt.js`、`ds-bot/src/host/roster.js`、`ds-bot/src/host/tools.js`
- 证据等级：source-read
- 许可证核验：Apache-2.0 许可证，本仓 `omnimux-bots` 既有实现已带 `NOTICE` 归因；本期仅参照提示词双段缓存与占名锁边界，未新增复制源码
- 借鉴点：保持公共团队规则与个体身份双段拆分保缓存；沿用占名锁、预设兼容性校验与「用户专属指令优先于系统开场」原则。
- 不采用及原因：不沿用单页平铺全部工程参数的空白表单，避免新用户在未看到角色范例前就被模型、思考强度、目录与权限参数劝退。
- 反面样本或已知限制：DS-Bot 仅在创建后发一句固定开场问候，缺少「首轮交付真实小结果再反写人设」的闭环，也缺少默认的只读起步约束。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：保持空白新建表单，仅在填 brief 时发首条消息） | 改动面最小，无需新增模板数据与状态字段 | 新用户冷启动门槛高，易建出空泛指令 Bot，也容易缺少默认只读起步约束 | 首次接触创作/运营 Bot 的用户面对空白表单与空聊天不知如何起步 | 放弃 |
| 方案 B（推荐方案：8 套 OmniMux 场景模板 + 预填精简表单 + 动态 `systemPrompt.context` 首轮引导与三步启动卡） | 显著降低建 Bot 门槛，首轮直出小结果并自动沉淀人设，且不破坏静态提示词缓存与既有菜单契约 | 需新增模板目录、扩展 `bot` 可选字段并维护 `firstRun` 退出判定与启动重试路由 | 若混淆合成 kickoff 回合与用户首回合会提前退出引导；须通过 `source.role === 'kickoff'` 严格区分 | 采用 |

### 证伪条件与最小验证

- 推翻条件：合成 kickoff 回合结束后提前清零 `firstRun`，或动态首轮规则污染静态 `systemPrompt.section` 导致跨 Bot 前缀变化，或破坏既有侧边栏 `+` 菜单与无 `firstRun` 单测契约。
- 最小实验：通过 `templates.test.js` 校验 8 套模板数据与拼装输出，通过 `first-run.test.js` 验证合成 kickoff 与用户首回合的状态机迁移，通过 `sidebar-1to1-align.e2e.test.js` 与真实 Chromium 验证双主题与 `390px` 窄屏表现。
- 原创与许可证声明：全部代码、8 套中文场景模板文案与交互演示为本仓原创实现，未复制第三方源码或视觉资产。

## 回归验证

### 宿主系统提醒消息不得提前结束首轮引导

- 输入范围：来自开发版真实会话日志的 DSH 0.4.0-rc.1 首轮开场回合事件序列，包含 `omnimux-bots-own-memory`、`omnimux-bots`（`role: 'kickoff'`）、`agent-instructions`、`runtime-context`、`skill-catalog`、缺失 `source` 字段的系统提醒消息、匹配 `kickoffRequestId` 的 `user` 来源消息，以及后续真实的 `user` 或 `retry` 来源用户消息。
- 性质：首轮退出跟踪器仅将 `source.kind` 为 `user` 或 `retry` 且不匹配当前 `firstRunKickoff.requestId` 的消息计为用户首回合输入；任何宿主注入或开场回合消息完成时必须保持 `firstRun: true`，用户首个正常回合完成后才置为 `false`。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/first-run.test.js`
- 撤回后失败：在修复前的黑名单实现下运行 `node --test plugins/plugins/omnimux-bots/src/host/first-run.test.js`，`first-run tracker allows only user/retry sources and ignores DSH 0.4.0-rc.1 system-reminder user/message events` 在开场回合结束处断言 `completed` 为 `[]` 失败（实际返回 `['bot-dsh-v4']`）。
- 恢复后通过：改用 `user`/`retry` 白名单实现后同一命令 9/9 通过（含 35/35 关联回归全部通过），退出码为 0。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/client/templates-first-run.e2e.test.js` :: `FirstRunBootCard renders pending, failed with retryKickoff, compact sent hint, and hides after firstRun exits`
  - 原断言：开场问候重试成功并处于 `sent` 空闲态时，页面渲染 `.omx-first-run-hint` 常驻提示条。
  - 必须改的理由：用户确认对齐参考项目（Orca `NativeChatBotHomeScope`）和 Apple 桌面克制原则，开场问候完成后完全取消输入框上方的常驻提示条。
  - 新期望证据：重命名后的用例 `FirstRunBootCard renders attached pending dock, failed retry, and disappears cleanly once kickoff finishes` 断言 `sent` 空闲态下 `.omx-first-run-hint`、`.omx-first-run-card` 与 `.omx-task-dock` 均为 `null`，宿主 `firstRun: true` 仍保留至用户发送并完成首条真实消息。
- `plugins/plugins/omnimux-bots/src/client/templates-first-run.e2e.test.js` :: `FirstRunBootCard honors boolean sessionStatus.running and isolates retry errors across Bot switches`
  - 原断言：`sessionStatus.running` 由 `true` 变为 `false` 后，页面渲染 `.omx-first-run-hint`。
  - 必须改的理由：同上，开场问候完成后不再保留常驻提示条。
  - 新期望证据：同一用例现断言 `running: false` 后 `.omx-first-run-card`、`.omx-first-run-hint` 与 `.omx-task-dock` 均为 `null`，其余布尔状态与跨 Bot 重试报错隔离断言全部保留并通过。
