# 新建 Bot 弹窗收敛、三栏智能体选择器与 5 个通用协议引擎对齐（阶段一）

- 关联工单：[#1493](https://github.com/omnimux-ai/omnimux-client/issues/1493)
- 关联契约：[DESIGN.md](../DESIGN.md)、[ui-copy-naming.md](../plugins/docs/contracts/ui-copy-naming.md)、[plugin-agent-tools-inventory.md](../plugins/docs/contracts/plugin-agent-tools-inventory.md)
- 交互演示：[bots-create-modal-1to1-align-demo.html](../ui-demo/bots-create-modal-1to1-align-demo.html)

## 假设

1. 将 `BotFormModal` 收敛为极简主面板（顶部淡色渐变带、64px 圆角方形头像按钮与编辑浮层、大号无框名称输入、5 行职责输入框、`智能体` 全宽触发器与虚线 `+ 关联到项目` 胶囊，底部提供 `模板` 与带 `⌘↵` 提示的 `创建` 主按钮），移除创建入口中的 `更多选项` 抽屉及单机环境下无意义的「电脑」单选下拉框；角色短标、主 Bot 身份、隐私模式、智能体预设、所属分组与附加可读目录统一在创建后通过 Bot 设置面板或编辑弹窗配置（从分组菜单新建仍静默保留目标分组 `defaultSectionId`）。
2. 将原本扁平混排的 `<DropdownSelect>` 模型下拉替换为 1:1 对齐的三栏智能体选择器（顶部 `聊天默认`、全局搜索框与 `↻` 实时刷新按钮、左 `46px` 品牌图标轨、中模型列与懒探测状态、右 `176px` 推理强度列、底部按智能体能力过滤的 `权限` 行），可一次完成云端与本地 CLI 智能体切换、模型刷出、思考强度调节与权限配置，且严格遵守 `DESIGN.md` v3.0 L2 高不透明背板（无 `backdrop-filter`）与隐私 Bot 权限红线。
3. 在 `src/host/local-agents/engines.js` 补齐 5 个走通用 ACP 协议的内置引擎（`local-opencode2`、`local-omp`、`local-hermes`、`local-mimo-code`、`local-dsh-cli`），并校准既有 20 个引擎的环境变量、版本探测参数（如 Hermes `['acp', '--version']`）、同名非 DSH 二进制拦截（`refusedVersionIsAnotherProgram`）、模型清单解析（Qoder `Display Name (model-id)` 与 OpenCode 详情输出）、`railOrder` 与 `permissionModes`，同时保持现有 24 个内置 CLI 与云端模型能力不退化。
4. 底部 `模板` 入口直接复用主干已上线的场景模板库（`BotTemplatesDialog.jsx` + `src/templates.js`），保留首轮引导 `firstRun` 与套用模板后的默认只读起步开关，避免出现双套模板真源。阶段二再独立补齐 Pi（RPC）、Muse（MSP）与 ZCode（app-server）三个专有协议驱动。

## 证伪方式

1. 若 `corepack pnpm --dir plugins run build:all`、`corepack pnpm --dir plugins --filter omnimux-bots test`、`corepack pnpm --dir plugins --filter omnimux test` 或 `cd app && corepack yarn typecheck` 任一失败（含未分类 skip），则功能或集成假设不成立。
2. 若 `verify:dsw-tokens`、`guard:popover`、`lint:i18n`、`verify:stages`、`test:ui`、`verify:decision-research`、`verify-anti-slop.test.mjs`、`workspace-check.mjs --check` 或 `corepack pnpm prepush:check` 任一失败，则设计系统、文案命名或公开仓边界假设不成立。
3. 若真实 Chromium 验收（涵盖演示页与构建后插件 UI）在亮/暗双主题及桌面/`390px` 窄屏下出现横向溢出、浮层透底或带 `backdrop-filter`、嵌套权限菜单被父级关闭或被层级遮挡、字号低于 `12px` 或出现中点分隔符，则视觉与交互假设不成立。
4. 若 `local-dsh-cli` 把退出码非零的无关 `dsh` 可执行文件误报为可用，或 `roster.createBot` 在无 `workspaceId` 且无 `workDir` 时未能落入团队目录，或隐私 Bot 可通过新选择器选择 `danger-full-access` / 共享工作区，则宿主安全与兼容假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：本次仅改造 `plugins/plugins/omnimux-bots`（宿主 `local-agents/{engines,discover,acp,index}.js` 与 `roster.js`，客户端新增 `AgentBrandIcon.jsx`、`BotAgentPicker.jsx`、`BotAvatarPopover.jsx`、`BotProjectPopover.jsx` 与 `create-bot-1to1-align.e2e.test.js`，重构 `commands.jsx`、`tree.jsx`、`styles.css`、`locales/{core,localAgents}.js` 并复用主干 `BotTemplatesDialog.jsx` + `src/templates.js` 及更新相关测试与 `README.md`）、`app/dsh-desktop-next/e2e/support/bots-m{1,5}-flow.ts` 选择器、本规格及演示 HTML；不修改 `app/deepseek-harness`，不新增运行时依赖，不改变 29 项工具清单与数据库 Schema，不提交任何二进制媒体资产。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：a7db3c3762e51d1caf3c63449979196734ef3771
- 证据引用：https://github.com/stablyai/orca/blob/a7db3c3762e51d1caf3c63449979196734ef3771/src/renderer/src/components/bots/create/NewBotDialog.tsx ; https://github.com/stablyai/orca/blob/a7db3c3762e51d1caf3c63449979196734ef3771/src/renderer/src/components/bots/chats/BotAgentLaunchPicker.tsx ; https://github.com/stablyai/orca/blob/a7db3c3762e51d1caf3c63449979196734ef3771/src/renderer/src/components/agent/AgentLaunchPickerDropdown.tsx ; https://github.com/stablyai/orca/blob/a7db3c3762e51d1caf3c63449979196734ef3771/src/renderer/src/components/agent/AgentPickerAgentRail.tsx ; https://github.com/stablyai/orca/blob/a7db3c3762e51d1caf3c63449979196734ef3771/src/renderer/src/components/agent/AgentLaunchEffortColumn.tsx ; https://github.com/stablyai/orca/blob/a7db3c3762e51d1caf3c63449979196734ef3771/src/renderer/src/components/bots/workspaces/BotProjectPicker.tsx ; https://github.com/stablyai/orca/blob/a7db3c3762e51d1caf3c63449979196734ef3771/src/shared/bots/core/bot-agents.ts ; https://github.com/stablyai/orca/blob/a7db3c3762e51d1caf3c63449979196734ef3771/src/main/agent-acp/acp-launch-registry.ts
- 证据等级：source-read
- 许可证核验：MIT；仅借鉴弹窗信息层级、三栏智能体选择器结构、智能体排序与 ACP 启动契约，未复制任何代码、文案、模板或位图资产；全部新增图标 SVG、模板文案与实现均为本仓原创（AGPL-3.0）。
- 借鉴点：淡色顶部色带、64px 头像编辑浮层、大号无框名称输入、5 行职责输入框、三栏智能体选择器（顶部 `聊天默认`、全局搜索+刷新、左品牌图标轨、中模型列、右推理强度列、底权限栏）、虚线 `+ 关联到项目` 胶囊与模板库入口。
- 不采用及原因：不放单机环境下无切换能力的「电脑」单选下拉框（避免假选项与界面冗余）；不采用半透明 `backdrop-filter` 浮层背板（违反 `DESIGN.md` v3.0 L2 高不透明契约与 `guard-no-transparent-popover.mjs`）；不使用中点分隔符拼接摘要文案（违反零中点契约）；不照搬位图吉祥物或外部图片资源（违反二进制媒体零新增红线）。
- 反面样本或已知限制：Orca 28 个内置 Bot 智能体中有 3 个（Pi、Muse、ZCode）使用独立专有协议（RPC / MSP / app-server），若强行塞入通用 ACP 列表会导致无法启动；因此拆分为阶段一（5 个通用 ACP 引擎）与阶段二（3 个专有协议驱动）。

### 对标 2：omnimux-client 现状基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：2c302732a
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/2c302732a/DESIGN.md ; https://github.com/omnimux-ai/omnimux-client/blob/2c302732a/plugins/plugins/omnimux-bots/src/client/commands.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/2c302732a/plugins/plugins/omnimux-bots/src/host/local-agents/engines.js ; https://github.com/omnimux-ai/omnimux-client/blob/2c302732a/plugins/plugins/omnimux-bots/src/host/local-agents/acp.js
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓主仓基线，原位演进）。
- 借鉴点：复用 `dsh-ui-kit` 原语、`--dsw-*` 与 `--omnimux-accent-*` Token、`PermissionPicker`、`AvatarPicker`、现有 `local-agents` 安全白名单与 `cleanEnv()` 隔离、以及 `roster.createBot` 隐私隔离契约。
- 不采用及原因：淘汰冗长的垂直平铺新建表单（角色短标/头像网格/指令/目录/模型/20 色板/主 Bot/隐私模式全部展开导致首屏拥挤），淘汰把云端模型和 20+ 本地 CLI 混在一个扁平下拉列表的旧交互。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（最小改动：只加 5 个引擎到现有扁平下拉） | 不改 UI 测试 | 弹窗依旧拥挤，用户无法快速浏览各智能体模型、思考强度与权限档位 | 29 个内置 CLI + 云端模型混在同一下拉列表，查找与切换效率低 | 放弃 |
| 方案 B（推荐方案：两阶段推进，阶段一交付 5 个 ACP 引擎 + 收敛弹窗 + 三栏选择器 + 模板库） | 首屏体验与参考图 1:1 对齐，阶段一范围可控、可完整实测；阶段二专注 3 个专有协议驱动 | 需新增 6 个客户端模块化组件并更新既有 `BotFormModal` UI 测试选择器 | 需处理嵌套权限浮层的点击穿透与层级遮挡，以及非 DSH 同名二进制误判 | 采用 |
| 方案 C（一次性全做 28 个含 Pi/Muse/ZCode 专有协议） | 单次 PR 覆盖全部 28 个 | 改动跨度大、协议调试周期长且缺乏本机真机全量联调环境 | 拖延弹窗收敛与三栏选择器的交付与验收 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：演示页或成品界面在亮/暗双主题、`390px` 窄屏出现重叠、透底、横向溢出或违背 `UI01–UI12`；或 5 个新引擎探测/权限过滤/隐私隔离/`prepush:check`/CI 任一失败。
- 最小实验：先在隔离 Chromium 中验证交互演示页 `ui-demo/bots-create-modal-1to1-align-demo.html`（默认态、头像浮层、三栏智能体选择器、跨智能体搜索、项目关联浮层、模板弹窗、亮/暗与 `390px`），实看截图确认后再实施宿主与客户端代码，并完成撤回/恢复回归证伪。
- 原创与许可证声明：新增 `AgentBrandIcon.jsx`、`BotAgentPicker.jsx`、`BotAvatarPopover.jsx`、`BotProjectPopover.jsx`、`create-bot-1to1-align.e2e.test.js`、本规格与演示 HTML 均为本仓原创编写（AGPL-3.0）。

## 回归验证

### 同名非 DSH 可执行文件拦截与 `resolveRouteMeta` 失活保护

- 输入范围：存在可执行文件 `dsh` 但 `--version` 返回非零退出码（模拟无关同名程序），以及随后替换为返回有效版本的 `dsh` 可执行文件；覆盖 `scan({ probe: true })`、`scan({ probe: false })`、`localAgentCapability('local-dsh-cli')` 与 `localAgentLaunchPreset('local-dsh-cli')`。
- 性质：对 `refusedVersionIsAnotherProgram: true` 引擎，版本探测失败时扫描面与单路由解析面必须同时 fail-closed 返回 `available: false` 且不暴露 `executable`；有效版本探测通过后恢复为可用。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/local-agents/local-agents.test.js`
- 撤回后失败：临时关闭 `index.js` 中 `versionRefused` 标记并运行 `node --test --test-name-pattern="Phase 1 ACP engines catalog" src/host/local-agents/local-agents.test.js`，退出码 `1`（断言 `unrelated dsh binary failing --version must not be marked available`）；另临时关闭 `resolveRouteMeta` 中 `probeCache.get(baseRoute)?.versionRefused === true` 后重跑同一命令，退出码 `1`。
- 恢复后通过：恢复两处判定后运行同一命令，退出码 `0`（`pass 1 / fail 0`）。

### 宿主模型目录 `label` 字段显示名回退

- 输入范围：仅提供 `ref` 与 `label`（缺 `name` 与 `id`）的宿主模型条目（如 `openai/gpt-5`），以及带 `name` 或 `default` 的本地与云端模型条目。
- 性质：`BotAgentPicker` 在触发器、全局搜索与当前智能体列表三处均按 `name || label || id || splitRef(ref)?.model || ref` 稳定渲染可读显示名，不可用项同步展示缺密钥或未安装提示。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js`
- 撤回后失败：临时将 `modelDisplayName` 回退链缩回 `return m.name || m.id || ''` 并运行 `node --test --test-name-pattern="custom creation modal loads catalogs" src/client/bot-team-ui.e2e.test.js`，退出码 `1`（未找到 `GPT-5` 选项断言失败）。
- 恢复后通过：恢复完整回退链后运行同一命令，退出码 `0`（`pass 1 / fail 0`）。

### 隐私模式内联目录输入框逐字符挂载与懒探测模型思考强度保留

- 输入范围：新建隐私 Bot 时逐字符输入目录（`/` -> `/private/vault`），以及通过左轨懒探测选择带 `reasoning.efforts` 的本地模型（`local-hermes/local-hermes-reasoner`）并设置 `high` 后提交创建。
- 性质：隐私模式下内联目录 `<InputField>` 在整个输入过程中保持同一 DOM 节点挂载不失焦；懒探测本地模型选中的推理强度必须通过 `modelMeta` 透传并在 `createBot` 请求体中完整保留。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/create-bot-1to1-align.e2e.test.js`
- 撤回后失败：临时将 `commands.jsx` 中 `{isPrivate && (` 改回 `{isPrivate && !hasCustomDir && (` 并运行 `node --test --test-name-pattern="PR #1524 review regressions" src/client/create-bot-1to1-align.e2e.test.js`，退出码 `1`（首字符输入后 DOM 节点被卸载）。
- 恢复后通过：恢复条件后运行同一命令，退出码 `0`（`pass 1 / fail 0`）。

### 场景模板主题色键白名单校验（复用 `src/templates.js`）

- 输入范围：合入 `origin/main` 后统一复用的 `src/templates.js` `BOT_TEMPLATES` 全部模板的 `color` 字段与 `DEFAULT_BOT_COLORS` 集合。
- 性质：每个模板的 `color` 必须属于 `DEFAULT_BOT_COLORS`，保证头像色板选中态、顶部淡色带 CSS 变量与宿主 `isValidColor` 持久化一致。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/create-bot-1to1-align.e2e.test.js`
- 撤回后失败：此前独立模板表含 `'teal'`/`'indigo'`/`'amber'` 时运行 `node --test --test-name-pattern="BotFormModal converged layout" src/client/create-bot-1to1-align.e2e.test.js`，退出码 `1`（模板颜色不在 `DEFAULT_BOT_COLORS`）。
- 恢复后通过：收口复用 `src/templates.js` 并保持全部模板颜色在白名单内，运行同一命令退出码 `0`（`pass 1 / fail 0`）。

### 高级选项开关顺序恢复（主 Bot 开关先于默认只读起步）

- 输入范围：存在仅含 `hidden: true` 成员的快照，通过空态 `自定义创建` 打开新建模式 `BotFormModal`，校验首个 `[role="switch"]` 的 `aria-checked` 状态。
- 性质：非编辑且未套用模板的新建模式下，`.omx-bot-advanced-panel` 内必须先渲染主 Bot 开关（`mainBot`）再渲染默认只读起步开关（`readOnlyStart`），与 `origin/main` 开关顺序一致，确保仅有隐藏 Bot 时主 Bot 开关默认处于开启态且可被首个开关断言命中。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js`
- 撤回后失败：当 `commands.jsx` 将 `!isEdit && !selectedTemplate` 的 `readOnlyStart` 开关置于 `mainBot` 之前时，运行 `node --test --test-name-pattern="only-hidden bots" plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` 退出码 `1`（`AssertionError: 'false' !== 'true'`）。
- 恢复后通过：将 `readOnlyStart` 开关移回 `mainBot` 与 `privacyMode` 之间并重新构建后，运行 `bot-team-ui.e2e.test.js`、`templates-first-run.e2e.test.js` 与 `create-bot-1to1-align.e2e.test.js` 全部 `58/58` 通过（退出码 `0`）。

### 三个弹层滚动锚定（触发器仍在视口内时重定位而不误关闭）

- 输入范围：`BotAgentPicker`、`BotAvatarPopover`、`BotProjectPopover` 打开态下，`document` 派发 `scroll` 事件且触发器位于视口内（`top: 120, bottom: 156`）或已滚出视口（`top: -80, bottom: -44`）。
- 性质：触发器仍在视口内时，弹窗或祖先容器滚动必须调用重定位并保持弹层打开（聚焦调用带 `{ preventScroll: true }` 避免额外滚动）；仅当触发器滚出视口时才关闭弹层。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/create-bot-1to1-align.e2e.test.js`
- 撤回后失败：临时将 `BotAgentPicker.jsx` 的 `onScroll` 改回无条件 `setOpen(false)` 后运行 `node --test --test-name-pattern="popover scroll anchoring" plugins/plugins/omnimux-bots/src/client/create-bot-1to1-align.e2e.test.js`，退出码 `1`（`BotAgentPicker: popover must stay open while trigger is in viewport`）。
- 恢复后通过：恢复三处弹层视口边界判定与 `preventScroll` 聚焦后运行同一命令，退出码 `0`（`pass 1 / fail 0`）。

### 套用模板后 1366×786 与 1280×720 首屏无裁切且编辑态高级项不挤出底栏

- 输入范围：新建模式 `BotFormModal` 套用首套内置模板（含顶部模板来源条与「默认只读起步」开关，不含 `更多选项` 抽屉）的创建态，以及编辑模式 `BotFormModal`（展开 `更多选项` 面板）；覆盖宿主 `Modal.tsx` 真实包裹结构（外层 `.content` 同时包住标题栏与表单主体）以及 `dsh-ui-kit` 默认 `min(56vh, 480px)` 高度限制。
- 性质：新建模式下外层内容区 `.omx-bot-form-body` 通过弹性列布局自适应 `[role="dialog"]` 剩余高度且不触发垂直滚动裁切（`scrollHeight <= 490px`，覆盖 `1366×786` 与 `1280×720` 预算），`.omx-bot-meta-bar`（`+ 关联到项目`）及底栏完整可见；编辑模式下 `.omx-bot-advanced-panel` 仅在内容区内部滚动，底栏不收缩、不被挤出弹窗。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/create-bot-1to1-align.e2e.test.js`
- 撤回后失败：临时撤回 `commands.jsx`（`contentClassName="omx-bot-form-body"`）与 `styles.css`（弹性高度与垂直间距收紧）后运行 `node --test --test-name-pattern="fits above the fold" plugins/plugins/omnimux-bots/src/client/create-bot-1to1-align.e2e.test.js`，退出码 `1`（`scrollHeight=484, clientHeight=391, class=_7dXmda_content dshUk-Dialog-body`）。
- 恢复后通过：恢复两文件改动后重跑同一命令，退出码 `0`（`pass 1 / fail 0`）。

## 旧标准变更

由于新建 Bot 弹窗从平铺表单收敛为 1:1 极简主面板，并替换为头像浮层、三栏智能体选择器与项目关联胶囊，以下既有测试断言按新交互同步更新：

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `custom creation modal loads catalogs, disables broken/unselectable options, handles >24KB payload via /actions, and toggles collapsible sections`
  - 原断言：通过 `[aria-label="模型"]` 打开 `[role="menu"]`，职责框占位符为 `说明职责分工、输出标准或协作边界`。
  - 变更理由与新证据：模型入口收敛为三栏智能体选择器 `[aria-label="智能体"]`（`.omx-agent-picker-popover` 内 `[role="menuitemradio"]`），职责框占位符对齐为 `它是谁，负责什么`；已由 `bot-team-ui.e2e.test.js` 与 `create-bot-1to1-align.e2e.test.js` 验证通过。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `BotFormModal Edit mode and BotInspector Settings clear permission via Follow default (permission: null)`
  - 原断言：直接在 `BotFormModal` 根节点查找 `[aria-label="权限预设"]`。
  - 变更理由与新证据：权限选择器收进三栏智能体选择器底部栏，编辑态改为先打开 `[aria-label="智能体"]` 再操作 `.omx-agent-picker-popover [aria-label="权限预设"]` 清除权限并保存；已复验通过。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `BotInspector resets modal state and remounts form cleanly when switching between Bots`
  - 原断言：查找职责框 `textarea[placeholder="说明职责分工、输出标准或协作边界"]`。
  - 变更理由与新证据：职责框占位符更新为 `它是谁，负责什么`；切换 Bot 重置弹窗状态的核心契约未变，已复验通过。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 BotFormModal enforces dedicated workDir, extraDirs/main disable, and never-preset filtering`
  - 原断言：直接在弹窗根目录操作 `[aria-label="权限预设"]` 并校验 `[aria-label="工作目录"]` 按钮 `disabled`。
  - 变更理由与新证据：权限选择器位于 `.omx-agent-picker-popover` 底部栏，项目关联改为 `.omx-project-pill-dashed`（隐私模式下直达自定义目录输入且禁用共享工作区）；隐私禁用 `danger-full-access`、主 Bot 与附加目录的核心契约保留，已复验通过。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `create dialog previews a random avatar, lets every trait be picked, and submits a complete silhouette code`
  - 原断言：在弹窗主面板直接查找 `.omx-avatar-preview` 与特征按钮。
  - 变更理由与新证据：头像编辑收敛为 64px 方形头像触发器（`.omx-bot-hero-avatar-btn`）点击弹出的 `.omx-avatar-popover`；特征选择与提交编码契约不变，已复验通过。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `create dialog shuffle button replaces the whole avatar and always yields a valid code`
  - 原断言：在弹窗主面板直接查找随机按钮。
  - 变更理由与新证据：随机按钮移入 `.omx-avatar-popover`；轮廓随机多样性与编码校验不变，已复验通过。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `edit dialog shows the derived avatar for legacy Bots, sends nothing when untouched, and saves a changed one`
  - 原断言：在编辑弹窗主面板直接读取 `.omx-avatar-preview`。
  - 变更理由与新证据：改为点击 `.omx-bot-hero-avatar-btn` 打开 `.omx-avatar-popover` 读取与修改轮廓；未改动不写入 `avatar` 契约不变，已复验通过。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `Modal UI standard (#728): TeamSettingsDialog omits footer Close and locks teamOnly MemoryPanel, and sibling modals unify widths and button hierarchy`
  - 原断言：新建模式弹窗底部包含 `取消`（outline）与提交主按钮。
  - 变更理由与新证据：1:1 对齐参考图后，新建模式底部改为幽灵态 `模板`（`.omx-bot-templates-btn`）与主按钮 `创建`（群聊与分组弹窗仍保留 `取消` + 主按钮）；已复验通过。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `S7 DS Bot v0.4.15 UI polish: inline role tag, section tray, BotFormModal hierarchy, Model API rename, and localized error details`
  - 原断言：字段顺序为 `说明职责分工...` -> `[aria-label="工作目录"]` -> `[aria-label="模型"]`。
  - 变更理由与新证据：收敛后主面板信息层级改为 `职责框（它是谁，负责什么）` -> `[aria-label="智能体"]` -> `.omx-project-pill-dashed`；已复验通过。
- `app/dsh-desktop-next/e2e/support/bots-m1-flow.ts` :: `*`
  - 原断言：点击 `button[aria-label="模型"]` 并校验 `[role="menu"]` 浮层几何与不透明背板。
  - 变更理由与新证据：同步改为点击 `button[aria-label="智能体"]` 并校验 `.omx-agent-picker-popover[role="dialog"]`。
- `app/dsh-desktop-next/e2e/support/bots-m5-flow.ts` :: `*`
  - 原断言：直接点击隐私开关并校验 `[aria-label="工作目录"]` 禁用与弹窗根节点权限菜单。
  - 变更理由与新证据：同步在 `verifyFirstBotPrivacyBlocked` 与 Step 1 中均先展开 `.omx-bot-advanced-toggle` 再查找隐私开关，核对 `.omx-project-pill-dashed` 并通过 `.omx-agent-picker-popover` 校验隐私 Bot 禁用 `danger-full-access`。
- `plugins/plugins/omnimux-bots/src/client/templates-first-run.e2e.test.js` :: `BotFormModal does not re-apply cleared template when bots list updates`
  - 原断言：清空已套用模板后断言 `.omx-bot-template-banner` 仍存在且 `data-has-template="false"`。
  - 变更理由与新证据：收敛后空白新建态不渲染顶部模板横幅（模板入口移至底部幽灵按钮 `.omx-bot-templates-btn`），清空模板后断言 `.omx-bot-template-banner` 已卸载为 `null`；模板防重套用核心契约不变，已复验通过。
