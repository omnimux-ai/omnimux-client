# 统一输入框在顶部时菜单向输入框下方展示

- 关联工单：#1867
- 影响范围：`@omnimux/client-shared/composer-geometry`、`omnimux`、`omnimux-assets`、`omnimux-market`、`omnimux-bots`

## 假设

在宽屏首页/新对话等输入框位于视口上半部（`[data-omnimux-starter-host]` 顶部落座或几何位于视口上半区且下方剩余空间 ≥ 160px）的场景下，将所有归属于 `[data-composer-card]` 的菜单与浮层统一收敛到 `@omnimux/client-shared/composer-geometry` 的单一真源判定（`resolveComposerCard`、`isComposerTopSeated`、`shouldOpenComposerMenuBelow`、`computeComposerPopoverVertical`）后：

1. 权限预设菜单（上游 `<Menu side="top" portal>`）、模型/智能体切换器（`ComposerSwitcherPopover`）、常用提示词浮层（`QuickPromptsPopover`）、技能选择器（`SkillPickerPanel`）、输入触发菜单（`+`、`/`、`@`）、快捷方式模型选择器（`ModelPicker`）、底部登录方式菜单（`ComposerAuthChip`）、本地文件/文件夹二选一弹层（`local-picker.js`）、链接弹层（`VideoLinkPopover`）、剪辑上下文弹层（`ClipContextChip`）与群聊回复目标选择器（`GroupReplyPicker`）在输入框处于顶部时均严格在输入框底边下方 4–8px 展开，不遮挡输入框正文与标题，且高度受视口底边约束。
2. 当输入框位于底部（活跃会话、分栏紧凑态、滚屏吸底 `[data-omnimux-dock-open]` 或视口下方空间不足 160px）时，所有菜单保持向输入框上方展开。
3. 所有非输入框菜单（左右侧栏、上下文右键菜单 `[data-context-menu]`、`heroWorkspaceRow` 等）严格隔离，不被修改。

## 证伪方式

在 JSDOM 与真实 Chromium 浏览器中分别构造顶部态（宽屏 1440×900 首页 `[data-omnimux-starter-host]`、亮暗双主题）与底部态（活跃会话底部、滚屏吸底 `[data-omnimux-dock-open]`、窄屏 520px 分栏紧凑态），以及非输入区对照菜单（侧栏菜单、`heroWorkspaceRow` 菜单、右键菜单）：

1. 若任一输入框菜单在顶部态仍出现 `menuRect.bottom <= cardRect.top`、覆盖输入框正文/标题或超出视口底边，即判方案失效。
2. 若底部态或下方空间不足 160px 时菜单仍强制向下展开并被底边裁切，即判方案失效。
3. 若侧栏、右键菜单或 `heroWorkspaceRow` 菜单被错误打上 `data-omnimux-composer-menu-below`，即判隔离失效。
4. 对每一处核心修复在内存中临时撤回并运行对应回归测试，确认业务断言真实失败，恢复后全部通过。

## 免调研声明

本次改动属于 `L2-Light` 内部交互一致性收口：沿用仓内 `plugins/plugins/omnimux/src/client/composer-commands-i18n.js` 既有的输入框菜单向下定位模式、`plugins/packages/client-shared/src/composer-geometry.js` 共享几何契约以及上游 `Menu.module.css` 原生 CSS Anchor Positioning 机制（不修改只读上游子模块）。不新增运行时依赖、不改变公共协议或持久化 Schema、不涉及安全边界改造。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/composer-commands-i18n.test.js` :: `shouldPlaceMenuBelow follows composer position only while the plus menu is the one opening`
  原标准仅在加号按钮展开且下方空间 ≥ 160px 时向下展开，并要求斜杠联想固定在上方；现按需求统一为输入框在顶部态（顶部落座或下方可用空间大于上方且 ≥ 160px）时所有输入触发菜单（`+`、`/`、`@`）均向下展开，输入框位于下半区或下方空间不足 160px 时保持向上展开。
- `plugins/plugins/omnimux/src/client/composer-commands-i18n.test.js` :: `syncMenuPlacement keeps slash suggestions above the input box even when the composer is at the top`
  原标准强制斜杠联想在顶部输入框时仍向上展开（会导致顶部裁切与遮挡标题）；现统一改为输入框在顶部时同样向输入框下方展开，输入框位于底部时向上展开。
- `plugins/plugins/omnimux/src/client/composer-bottom-menu-click.e2e.test.js` :: `斜杠联想不跟随加号，顶部输入框仍在上方`
  原 E2E 断言要求顶部输入框下斜杠联想固定向上；现按统一规则改为顶部输入框时同样向输入框下方展开（`data-placement="bottom"`、`top: calc(100% + 4px)`），底部输入框时保持向上展开。

## 回归验证

### 顶部输入框几何判定与弹层垂直定位

- 输入范围：顶部落座（`[data-omnimux-starter-host]`）、多行顶部、滚屏吸底（`[data-omnimux-dock-open]`）、分栏紧凑态、底部会话及下方空间小于 160px 的短视口。
- 性质：顶部落座且下方可用空间 ≥ 160px 时 `shouldOpenComposerMenuBelow` 返回 `true` 并给出 `placement: 'bottom'`；吸底、紧凑态、底部或下方空间不足 160px 时保持向上展开。
- 属性用例：`plugins/packages/client-shared/test/composer-geometry.test.mjs`
- 撤回后失败：运行 `node --test plugins/packages/client-shared/test/composer-geometry.test.mjs`，顶部落座场景下 `shouldOpenComposerMenuBelow` 返回 `false`，断言 `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: actual: false, expected: true`。
- 恢复后通过：同一命令和输入全部通过，退出码为 0。

### 输入区原生悬浮菜单与输入触发菜单向下展开

- 输入范围：顶部与底部输入框下的 `+`、`/` 触发菜单，以及上游 `<Menu side="top" portal>` 权限/智能体菜单、侧栏菜单、右键菜单（`[data-context-menu]`）与 `heroWorkspaceRow` 菜单对照样本。
- 性质：顶部输入框下输入触发菜单与归属 `[data-composer-card]` 的原生悬浮菜单统一标记向下展开，非输入区菜单严格保持原位不打标记；底部输入框恢复向上展开。
- 属性用例：`plugins/plugins/omnimux/src/client/composer-commands-i18n.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/client/composer-commands-i18n.test.js`，`shouldPlaceMenuBelow`、`syncMenuPlacement`、`syncComposerPortaledMenus`、`syncAllComposerMenus` 与 `installMenuAutoSync` 等 6 条业务断言失败（退出码 1）。
- 恢复后通过：同一命令和输入全部通过，退出码为 0。

### 模型与智能体切换器向下展开

- 输入范围：宽屏 1440×900 顶部落座首页、底部输入框与短视口下的 `ComposerSwitcherPopover` 与 `ComposerAuthChip`。
- 性质：顶部落座且下方空间充足时以 `data-placement="bottom"` 在输入框下方展开，底部态保持 `data-placement="top"` 向上展开且受视口高度约束。
- 属性用例：`plugins/plugins/omnimux/src/client/composer-switcher/composer-switcher.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux/src/client/composer-switcher/composer-switcher.test.js`，短视口顶部态与宽屏 1440×900 顶部态两条用例失败，断言 `short viewport near top must flip below card`（`actual: 'auto', expected: '108px'`）。
- 恢复后通过：同一命令和输入全部通过，退出码为 0。

### 常用提示词浮层向下展开

- 输入范围：底部有可见任务栏/悬浮条的会话态、短视口（500px 高）以及 900px 高顶部落座首页下的 `QuickPromptsPopover`。
- 性质：顶部态切换为 `data-placement="bottom"` 并设置 `--omnimux-qp-top` 移除 `--omnimux-qp-bottom`；底部态继续锚定可见 dock 条上方并受视口约束。
- 属性用例：`plugins/plugins/omnimux-assets/src/client/quick-prompts.e2e.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-assets/src/client/quick-prompts.e2e.test.js`，`QuickPromptsPopover anchors above visible dock bars and clamps bottomOffset on short viewports` 在顶部态未能满足 `data-placement="bottom"` 断言而失败（退出码 1）。
- 恢复后通过：同一命令和输入全部通过，退出码为 0。

### 技能选择器向下展开

- 输入范围：宽屏 1440×900 顶部落座（`card.top=240, bottom=350`）与滚屏吸底（`[data-omnimux-dock-open]`, `card.top=760, bottom=880`）下的 `SkillPickerPanel`。
- 性质：顶部态以 `data-placement="bottom"` 在输入框底边下 8px（`top: 358px`）展开且 `maxHeight` 裁剪为 `480px`；吸底态翻回 `data-placement="top"` 且 `top < card.top`。
- 属性用例：`plugins/plugins/omnimux-market/src/client/skill-picker-placement.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-market/src/client/skill-picker-placement.test.js`，顶部态 `data-placement` 实际为 `'top'`，断言 `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: actual: 'top', expected: 'bottom'`。
- 恢复后通过：同一命令和输入全部通过，退出码为 0。

### 群聊回复目标选择器向下展开

- 输入范围：宽屏 1440×900 顶部落座（`card.bottom=350`）、紧缩下方空间（`card.bottom=690`, `spaceBelow=210`）、右侧栏打开（`seat` `justifyContent: 'flex-end'`）与滚屏吸底（`[data-omnimux-dock-open]`）下的 `GroupReplyPicker`。
- 性质：顶部落座时在输入框底边下 6px 展开且 `maxHeight` 严格收敛到视口底边（不回压覆盖输入框底边）；紧缩下方空间时 `top=696 >= 690` 且 `maxHeight=196`；右侧栏打开或吸底时翻回上方展开。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/group-reply-picker-placement.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-bots/src/client/group-reply-picker-placement.test.js`，撤回 `maxHeight` 与防回压逻辑后断言 `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: actual: undefined, expected: 280`（退出码 1）。
- 恢复后通过：同一命令和输入全部通过，退出码为 0。

## 兄弟路径排查

以下归属输入框的浮层与菜单已一并统一至同一几何判定并补齐或复用单测/浏览器验证：`composer-mention-menu.js`（`@` 提及菜单）、`ComposerAuthChip.jsx`（底部登录方式菜单）、`ModelPicker.jsx`（快捷方式模型选择器，同样约束 `maxHeight` 不超底边）、`local-picker.js`（本地文件/文件夹二选一弹层）、`VideoLinkPopover.tsx`（链接弹层，已补顶/底双向断言）与 `ClipContextChip.jsx`（剪辑上下文弹层，已补防重叠与顶/底双向单测）。
