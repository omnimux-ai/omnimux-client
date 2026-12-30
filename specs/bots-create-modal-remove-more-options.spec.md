# 新建 Bot 弹窗移除「更多选项」抽屉

Refs #1493

## 假设

1. 角色短标、主 Bot 身份、隐私模式、智能体预设、所属分组、附加可读目录与初始简报在新建 Bot 阶段均非必填，移出新建弹窗并保留在创建后的 Bot 设置面板与编辑弹窗中，可显著降低首屏决策负担。
2. 移除创建入口的 `更多选项` 抽屉后，从分组右键菜单触发的新建仍静默保留 `defaultSectionId`，首个 Bot 创建仍自动携带 `main: true`，模板库及套用模板后的「默认只读起步」开关仍保持完整可用。

## 证伪方式

1. 若 `mode="create"` 下仍出现 `.omx-bot-advanced-toggle` 或 `.omx-bot-advanced-panel`，或创建后编辑弹窗丢失任一高级设置项，则范围假设不成立。
2. 若分组菜单触发新建不再携带 `sectionId`、首 Bot 创建不再携带 `main: true`、或套用模板后 `readOnlyStart` 开关失效，则兼容假设不成立。
3. 若客户端测试、门禁检查或 `app` 类型检查失败，则改动未达到合入条件。

## 无回归测试声明

本次为界面精简与已有测试预期同步（无新增缺陷修复）；创建态移除抽屉、编辑态保留完整高级设置、分组静默透传、首 Bot 自动升主与隐私隔离矩阵均已由下方更新后的自动化测试覆盖。

## 旧标准变更

按产品需求移除新建 Bot 弹窗中的 `更多选项` 抽屉及仅用于创建态的多余表单项，并将相关校验迁至创建后编辑态，逐条同步以下既有测试断言：

- `plugins/plugins/omnimux-bots/src/client/create-bot-1to1-align.e2e.test.js` :: `BotFormModal converged layout: hero avatar popover, templates prefill, conflict suggestion, Cmd+Enter with IME guard, and standalone edit`
  - 原断言：新建态断言 `.omx-bot-advanced-toggle` 的 `aria-expanded` 为 `'false'`。
  - 变更理由与新证据：新建入口不再渲染 `更多选项`，改为断言 `.omx-bot-advanced-toggle` 与 `.omx-bot-advanced-panel` 均为 `null`，并在独立 `key` 挂载的编辑态断言 `.omx-bot-advanced-panel` 默认展开且可见。
- `plugins/plugins/omnimux-bots/src/client/create-bot-1to1-align.e2e.test.js` :: `PR #1524 review regressions: inline private workDir stays mounted per keystroke and lazily probed model keeps effort on submit`
  - 原断言：在新建态展开 `.omx-bot-advanced-toggle` 开启隐私模式验证内联目录输入框不卸载，并在同一创建提交中断言 `private: true`。
  - 变更理由与新证据：隐私模式迁回创建后编辑态，第一部分改为在 `mode="edit"` 的隐私 Bot 上逐字符验证内联目录 `<input>` 保持同一 DOM 节点不卸载；第二部分保留在 `mode="create"` 验证懒探测本地模型 `effort: 'high'` 透传且 `private` 为 `undefined`。
- `plugins/plugins/omnimux-bots/src/client/create-bot-1to1-align.e2e.test.js` :: `real Chromium: template-applied BotFormModal fits above the fold at 1366x786 and 1280x720 without clipping meta bar or footer`
  - 原断言：在新建态点击 `.omx-bot-advanced-toggle` 构造 `expanded` 滚动态测量。
  - 变更理由与新证据：新建态移除 `更多选项` 后改为断言创建态无 `.omx-bot-advanced-toggle` 与 `.omx-bot-advanced-panel` 且首屏无裁切；`expanded` 内部滚动测量改由独立 `key` 挂载的 `mode="edit"` 提供。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `custom creation modal loads catalogs, disables broken/unselectable options, handles >24KB payload via /actions, and toggles collapsible sections`
  - 原断言：在新建弹窗展开 `.omx-bot-advanced-toggle` 填写 `extraDirs` 与新建分组 `内容团队`。
  - 变更理由与新证据：新建态改为断言无 `更多选项` 并经 `/actions` 提交 `>24KB` 指令；创建完成后打开 `BotInspector` 的 `编辑 Bot` 弹窗配置 `extraDirs` 与新建分组 `内容团队`，继续验证分组折叠持久化。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `BotTree treats only-hidden bots as no visible bots so custom creation defaults Main Bot switch ON`
  - 原断言：在新建弹窗读取首个 `[role="switch"]` 的 `aria-checked === 'true'`。
  - 变更理由与新证据：新建态不再渲染主 Bot 开关，改为提交创建后断言 `createBot` 请求体携带 `main: true`（首 Bot 自动升主语义不变）。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 BotFormModal locks privacy mode on first-Bot creation`
  - 原断言：在首个 Bot 的新建弹窗内断言隐私开关 `disabled === true` 及 `privacyFirstBotBlocked` 文案。
  - 变更理由与新证据：新建态不再渲染隐私开关，改为验证创建首 Bot 时发送 `main: true` 且无 `private`，随后在主 Bot 的 `编辑 Bot` 弹窗内断言隐私开关 `disabled === true` 且展示 `privacyMainBlocked` 提示。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 BotFormModal enforces dedicated workDir, extraDirs/main disable, and never-preset filtering`
  - 原断言：在新建弹窗展开 `.omx-bot-advanced-toggle` 验证附加目录、主 Bot、独立目录与 `danger-full-access` 禁用约束。
  - 变更理由与新证据：改为对非主 Bot 的 `编辑 Bot` 弹窗验证同一隐私隔离矩阵（附加目录阻断提示、移除后可开隐私、开启后禁用主 Bot、附加目录与 `danger-full-access`、清空目录阻断保存及保存提交 `updateBot`）。
- `plugins/plugins/omnimux-bots/src/client/apple-hig-wave1.e2e.test.js` :: `Wave 1: sidebar right-click context menu on Bot/Group/Section, cascading submenu, inline colors, and ConfirmModal safety`
  - 原断言：从分组菜单打开新建弹窗后断言文本包含 `核心组`（因高级区默认展开）。
  - 变更理由与新证据：新建态移除 `更多选项` 后改为断言无抽屉，填写名称并提交后断言 `createBot` 静默携带 `sectionId: 'sec-a'`。
- `app/dsh-desktop-next/e2e/support/bots-m5-flow.ts` :: `*`
  - 原断言：在空态新建弹窗断言 `privacyFirstBotBlocked`，在 Step 1 新建弹窗内直接开启隐私模式。
  - 变更理由与新证据：改为在创建弹窗断言无 `.omx-bot-advanced-toggle` 与 `.omx-bot-advanced-panel`；在创建默认主 Bot 后打开其 `编辑 Bot` 弹窗验证 `privacyMainBlocked`；在 Step 1 先创建 `隐私专员`（经项目胶囊指定独立目录）再在 `编辑 Bot` 弹窗开启隐私模式并验证全量隔离约束。
