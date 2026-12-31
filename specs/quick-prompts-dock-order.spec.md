# 常用提示词预选栏置于任务栏与其他输入区上方栏位之上

> 关联工单：#1712（续修布局顺序）

## 假设

1. 将 `omnimux-quick-prompts-bar` 在 `conversation.input.dock` 插槽中的注册 `order` 从 `90` 调整为 `-10`，使其严格排在任务栏（`todo`：`0`）、工作树进度/发送失败恢复条（`5`）、目标栏（`goal`：`10`）、群审批条（`15`）、队列栏与时间线/协作条（`20`）之上，避免提示词预选栏被夹在状态栏与输入框中间，并恢复队列栏贴合输入框顶边的设计几何。
2. 移除 `styles.js` 中 `[data-phase='hero'] .omx-qp-float-row { order: 1; }` 覆盖规则，改用 `margin-top: 4px;` 防止非 starter-host 首页与 `heroWorkspaceRow` 负底边距（`-8px` 叠加 `6px` gap 后的 `-2px` 重叠）贴死或盒模型重叠，同时将 `.omx-qp-float-row` 底部内边距从 `5px` 收紧至 `2px`，使堆叠时总间距稳定为 `8px`。
3. 调整 `QuickPromptsPopover.jsx` 的 `updatePopoverPosition` 同时扫描输入框停靠槽内位于输入框上方的可见栏位（忽略首页下方的快捷方式/引导区），将浮层 `bottom` 钳制在安全范围内，并在 `styles.js` 中把 `.omx-qp-popover` 的 `max-height` 改为 `min(560px, calc(100vh - var(--omnimux-qp-bottom, 88px) - 16px))`，避免任务栏展开后浮层顶边被视口裁切。

## 证伪方式

1. 插槽排序与布局几何反证：在活跃对话态同时挂载 `omnimux-quick-prompts-bar`、`todo`、`goal`、`queue` 与 `[data-composer-card]`，若预选栏底边未严格高于任务栏顶边、或任务栏/目标栏/队列栏任一层级倒置；或在首页态（含与不含 `[data-omnimux-starter-host]`）挂载同级 dock 栏与快捷方式行时，若预选栏掉到同级 dock 栏或输入框下方、或与 `heroWorkspaceRow` 发生重叠，即证伪假设 1 或假设 2。
2. 浮层锚定与视口反证：在常规视口（如 `1280×800` 及 `390px` 窄屏）的任务栏收起、任务栏展开以及预选栏收起三种状态下打开命令浮层，若浮层与任一可见上方栏位重叠、顶边溢出视口（`top < 12`）、或产生文档级横向滚动，即证伪假设 3；在 `500px` 矮视口叠加展开后的大高度状态栏时，受 `innerHeight - 220` 钳制取舍约束，优先保证 `top >= 12` 与可用高度 `>= 160px`（不强求避开整组 338px 堆叠），若溢出顶边或高度塌缩则证伪假设 3。

## 回归验证

### 预选栏停靠排序、首页无重叠与浮层锚定

- 输入范围：通过 `apply(ctx)` 注册的 `omnimux-quick-prompts-bar` 与同槽 `todo`（`0`）、`worktree-ui.progress` / `omnimux-failed-send-bar`（`5`）、`goal`（`10`）、`omnimux-bots-room-approval-dock`（`15`）、`queue`（`20`）共同排序；活跃态与首页态（含与不含 `[data-omnimux-starter-host]`，叠加 `heroWorkspaceRow` 的 `margin-bottom: -8px` 与 `.composerStack` `6px` 间距）；任务栏位于输入框上方且预选栏可见或收起，以及 `500px` 矮视口。
- 性质：预选栏注册 `order` 须为 `-10` 且严格排在所有 `0..20` 栏位之前；首页规则不得设置 `order` 覆盖且须设置 `margin-top: 4px` 确保与工作区行零盒重叠；`.omx-qp-popover` 须依据 `--omnimux-qp-bottom` 约束 `max-height`，并在预选栏收起时仍避开上方可见栏位顶边、在矮视口钳制 `bottomOffset` 为 `innerHeight - 220`。
- 属性用例：`plugins/plugins/omnimux-assets/src/client/quick-prompts.e2e.test.js`
- 撤回后失败：在基线提交 `origin/main` 上检查，`omnimux-quick-prompts-bar` 注册 `order` 为 `90`（晚于全部 `0..20` 栏位），`[data-phase='hero'] .omx-qp-float-row` 含 `order: 1`，`.omx-qp-popover` `max-height` 为固定 `calc(100vh - 110px)`，`QuickPromptsPopover.jsx` 未扫描 `conversation.input.dock` 也无 `maxBottom` 钳制；同时以 `padding-top: 4px` 运行时真 Chrome 探针报 `hero-nonstarter wsRow (28) must not overlap floatRow (26)`。
- 恢复后通过：改用 `order: -10`、`margin-top: 4px` 与动态 dock 锚定钳制后，运行 `node --test --test-force-exit plugins/plugins/omnimux-assets/src/client/quick-prompts.e2e.test.js`，6 项全部通过（退出码 0）。

## 旧标准变更

- `plugins/plugins/omnimux-assets/src/client/quick-prompts.e2e.test.js` :: `apply(ctx) registers Quick Prompts dock and toolbar slots with expected IDs and order`
  - 原断言：`assert.equal(dock.meta.order, 90)`
  - 变更原因：`conversation.input.dock` 中任务栏（`todo`：`0`）、工作树与失败恢复条（`5`）、目标栏（`10`）、群审批（`15`）及队列/时间线/协作条（`20`）均处于 `0..20` 区间，原 `order: 90` 导致提示词预选栏夹在状态栏与输入框中间；现按需求调整为 `order: -10` 置于所有状态栏上方。
  - 新期望证据：更新为 `assert.equal(dock.meta.order, -10)` 且 `< 0`，并新增同槽排序、真 Chrome 布局探针与浮层锚定回归测试及 `docs/evidence/quick-prompts-dock-order-qa.json`。
