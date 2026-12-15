# Wave 3 Orca 借鉴迭代：后台工作栏、回合级打断与侧栏规模治理 (#918)

> Issue: [#918](https://github.com/omnimux-ai/omnimux-client/issues/918)

## 交付范围

- **W3-1 后台任务常驻工作栏与标题徽标**：`TaskActionDock` 在存在未并重计数的活跃任务或协作委托时常驻紧凑 `.omx-worker-dock-pill`（分别展示运行中与待审批计数，150ms hover-intent 或点击向上弹出不透明 `.omx-worker-dock-popover`，`Escape` 关闭回焦，直达后台会话与行内停止），同时保留 `.omx-approval-card` 与 `.omx-pause-card` 直接显示在输入区上方；后台任务独立会话标题栏展示「后台任务」徽标与「返回主对话」入口。
- **W3-2 仅打断当前回合投递模式**：支持 `mode: 'queue' | 'steer' | 'interrupt'`（缺省向后兼容既有 `{ botId, taskId, sessionId }` 回执），`interrupt` 仅取消当前活跃回合（`keepInbox: true`，保留运行中 Shell 作业），经由共享 `steeringInterrupts` 状态在 `bot-tasks-events.js` 与 `scheduler-events.js` 协同吸收 `aborted` `turn/end` 并重新排队调度最新追问。
- **W3-3 默认权限真名、等待明细与侧栏治理**：`runtime-config.js` 返回 `defaultPresetName` 展示「跟随默认权限（<name>）」；`waitingView()` 与侧栏/检查器展示协作及审批等待对象、单号、耗时与跳转入口；侧栏支持实时搜索自动展开匹配分组，以及超 3 条终态历史任务自动折叠并保留当前选中项。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `TaskHeaderBar and TaskActionDock render nothing for project sessions, portal popover to body, handle sendTask/stopTask/report pagination, fg-handoff, paused/approvals, and readOnly`
  - 原断言：步骤 9 在解决完 `app-hidden-1` 与 `w-paused` 后断言 `assert.equal(dockRoot.children.length, 0)`；步骤 10 在 `readOnly: true` 副窗口模式下遍历 `dockRoot.querySelectorAll('button')` 一律断言 `disabled === true`。
  - 必须改的理由：该用例初始快照包含进行中的 `w-active` 协作且步骤 8 触发 `fg-handoff` 新建了运行中后台任务；Wave 3 上线 `TaskActionDock` Worker Dock 后，存在活跃后台任务或委托时输入区上方合法保留 `.omx-worker-dock-pill`（不应在有活跃工作时销毁），且只读副窗口需要保持检查性胶囊可点击以检视后台工作明细，仅禁用其内部及卡片上的全部变更操作按钮。
  - 新期望证据：步骤 9 保留校验 `.omx-approval-card, .omx-pause-card` 数量严格为 `0` 且 `.omx-worker-dock-pill` 持续存在；步骤 10 校验除 `.omx-worker-dock-pill` 外的全部变更按钮 `disabled === true`，并额外打开 `.omx-worker-dock-popover` 验证浮层内「停止任务」「取消工单」「发送指令」「打断转向」等变更按钮均处于禁用态（已在 `node --test` 全量 E2E 中实测通过）。
