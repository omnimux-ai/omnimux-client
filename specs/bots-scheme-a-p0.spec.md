# feat(bots): fix dark/light blue contrast and streamline BotInspector (#862)

## 背景

根据 Orca 与 OmniMux Bots 的视觉及交互对比审计，当前 `plugins/plugins/omnimux-bots` 存在两项高优先 P0 缺陷：

1. `omnimux` 宿主主题层为去除品牌蓝，将 `--dsw-static-deepseek-*`、`--dsw-static-blue-*`、`--dsw-alias-brand-primary` 与 `--dsw-alias-state-business-primary` 中和为黑白灰阶，导致 Bots 插件的五档蓝系配色（`deepseek`、`blue`、`cyan`、`sky`、`cobalt`）、运行态圆点（`.omx-bot-status-dot[data-state='running']`）、默认分组指示点与群聊忙碌成员胶囊在暗色下退化为纯白低对比图形，在浅色下塌缩为灰黑。
2. `BotInspector` 在窄右栏（300px 至 380px）下页签缺乏横向滚动保护；单段对话的 Bot 仍常驻低价值「分段」页签及内部说明占位；`bot.role` 以框型徽章堆叠在标题行；「概览」页签重复展示 5 项已在「设置」页签可编辑的字段及重复的底部「编辑 Bot」按钮；`MemoryPanel` 在只读/配置型子页（`变更` 与 `配置`）仍长期占据底部「提问/追加记忆」输入栏。

## 假设

1. 将五档蓝系配色、`--omx-state-running` 运行态强调色（含 `.omx-bot-status-dot[data-state='running']`、默认 `.omx-bot-section-dot` 与 `.omx-room-member-chip[data-busy]`）改写为仅基于白名单非中性化静态 Token（`--dsw-static-green-*` 与 `--dsw-static-violet-*`）的 `color-mix(in hsl, ...)` 组合，并针对暗色 `cobalt` 同步提升明度与切换深色眼部墨水（`--dsw-static-neutral-850`），即可在不改动 `omnimux` 宿主黑白化规则且零裸 Hex/RGBA 的前提下，在亮暗双主题保持清晰的蓝色色阶识别与至少 3.7:1 的头像主体和眼部对比度。
2. 为 `BotInspector` 页签栏外包横向可滚动容器 `.omx-bot-tabs-wrap`、仅在 `partIds.length > 1` 时渲染「分段」页签并在切换至单段 Bot 时自动回落至「概览」、将 `bot.role` 移为标题行下方紧凑副标题文本、将「概览」键值表精简为工作区路径边界并移除底部重复「编辑 Bot」按钮、以及将 `MemoryPanel` 的 `.omx-mem-ask-bar` 限定在 `summary` 与 `entries` 子页渲染，即可在不改变后端协议的前提下显著降低右栏冗余与窄屏截断风险。

## 证伪方式

1. 若在注入真实 `design-platform.css` 与 `omnimux` 单色中和 `HUB_CSS` 后的真实无头 Chromium 探针中，任意一档蓝系头像在亮/暗主题出现黑白灰度退化（蓝通道未显著高于红通道）、头像与眼部对比度不足 3.5:1、或运行态指示点丢失彩色辨识度，则假设 1 被证伪。
2. 若在 `300px` 与 `320px` 窄右栏真实渲染下 `.omx-bot-inspector` 出现整体横向溢出、`.omx-bot-tabs-wrap` 无法横向滚动、单段 Bot 仍显示「分段」页签或从多段 Bot 切换至单段 Bot 后内容区空白、或 `MemoryPanel` 在 `变更`/`配置` 子页仍挂载 `.omx-mem-ask-bar`，则假设 2 被证伪。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `BotInspector Settings clears unsupported effort when switching to a model that does not support it`
  - 原断言：通过固定下标 `[role="tab"][4]` 切换至 `BotInspector` 设置页签。
  - 变更理由：Issue #862 将「分段」页签改为仅在 `partIds.length > 1` 时显示，默认单段 Bot 的设置页签位于 4 格页签第 4 项（下标 3），按文本语义查找页签可避免对隐含下标的脆弱耦合。
  - 新期望证据：改用按文本查找「设置」页签，并新增单段 4 页签 / 多段 5 页签与自动回落测试。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `BotFormModal Edit mode and BotInspector Settings clear permission via Follow default (permission: null)`
  - 原断言：通过固定下标 `[role="tab"][4]` 切换至 `BotInspector` 设置页签。
  - 变更理由：单段 Bot 不再展示「分段」页签，设置页签顺序随条件收敛前移。
  - 新期望证据：改用按文本定位「设置」页签，继续严格校验从弹窗与设置页签清空权限预设为 `null` 的完整请求与状态断言。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M4 MemoryPanel in BotInspector supports summary/entries/history/config, pin/layer/edit/move/forget, tidy-undo, ask, race guard, and readOnly`
  - 原断言：在依次点击 `摘要`、`条目`、`变更`、`配置` 子页后，停留在 `配置` 子页直接向早前获取的 `askInput` 提交 `secret=abc` 触发 `memory/refused` 错误提示验证。
  - 变更理由：Issue #862 将 `.omx-mem-ask-bar` 收敛至 `summary` 与 `entries` 子页，`变更` 与 `配置` 子页不再挂载提问栏。
  - 新期望证据：先在 `变更` 与 `配置` 子页显式断言 `.omx-mem-ask-bar` 为 `null`，再切回 `摘要` 子页重新获取输入控件完成 `memory/refused` 错误本地化与竞态守护全部断言。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 BotInspector enforces privacy blockers, rotates sessionId via openSession, disables never permission, and isolates Tree/Group`
  - 原断言：在「概览」直接断言包含 `隐私模式禁用` 全字段只读表文本，并通过下标 `[role="tab"][4]` 打开设置页签。
  - 变更理由：虽然本用例通过 `extraDirs` 在非隐私及隐私场景保留了目录语义，但切换设置页签仍依赖 `[4]` 硬编码下标；「概览」已移除与「设置」重复的 5 项只读镜像字段并收敛目录展示。
  - 新期望证据：改用按文本查找「设置」页签，并保留全部 4 类隐私阻断、会话轮换、权限禁用与归档隔离断言，另以独立单测验证 `extraDirs` 在仅配置或开启隐私时才于「概览」展示。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 privacy locales (en + zh) contain zero middle dots and render cleanly in English`
  - 原断言：英文环境下通过下标 `[role="tab"][4]` 点击 `Settings` 页签。
  - 变更理由：英文单段 Bot 默认隐藏 `Parts` 页签，`Settings` 位于第 4 项（下标 3）。
  - 新期望证据：改用按文本 `'Settings'` 定位设置页签，完整保留零中点检查与英文隐私 UI 全部断言。
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `M5 BotInspector and BotTree keep Overview createTask/editBot and mutating buttons disabled in readOnly window`
  - 原断言：在 `BotInspector` 概览内容区内查找底部重复的「编辑 Bot」按钮并验证其 `disabled === true`。
  - 变更理由：Issue #862 移除「概览」底部与头部铅笔图标重复的「编辑 Bot」按钮，仅保留「新建任务」主按钮与头部 `[aria-label="编辑 Bot"]`。
  - 新期望证据：断言「概览」内「新建任务」为禁用态且不再渲染重复「编辑 Bot」文本按钮，同时直接验证头部 `[aria-label="编辑 Bot"]` 禁用且点击不弹窗。
