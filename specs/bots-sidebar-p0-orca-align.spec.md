# Bots 侧边栏三项 P0 交互对齐 Orca

关联工单：#1484

## 假设

1. 空状态隐藏无成员的空分组、将引导卡精简并补充“跳过/隐藏 Bots 栏”与底部恢复入口，同时取消收起“项目”后固定贴底的 `margin-top: auto`，可以让空态和少量 Bot 场景不再出现整屏空白，而长列表仍会自然撑满剩余高度并内部滚动。
2. 在 Bot 和群聊行右键菜单首位及 `F2` 快捷键接入与分组一致的原地行内重命名（自动抑制悬停浮卡、编辑中禁用拖拽、IME 安全提交与 Esc 取消还原焦点），能消除改名绕道详情面板的断点。
3. 顶栏新增标题旁“全部折叠/全部展开”按钮以及默认隐藏、悬停/筛选态显露的显示选项菜单（支持活跃状态优先、手动排序、最近活跃、按名称排序，以及基于真实运行状态的隐藏空闲 Bot、隐藏已结束任务筛选），并在非手动排序下拖拽重排时自动切为手动排序并弹出可撤销轻提示，可提升多 Bot 管理效率且不增加静息视觉噪音。

## 证伪方式

1. 在真实 Chromium 探针（`sidebar-split-layout.e2e.test.js`）中验证：收起“项目”且 Bots 为空或少量条目时，`projectsPaneTop` 紧贴 `botsPaneBottom`（差值 ≤ 2px）且不存在底部空洞；Bots 长列表（16 条）时自然撑满剩余高度并滚动；隐藏 Bots 后 `botsPane` 与分隔线高度均为 0px，底部恢复条可达并可一键还原。
2. 在 `sidebar-p0-orca-align.e2e.test.js` 与 `sidebar-1to1-align.e2e.test.js` 中验证：空状态不渲染空分组、跳过/隐藏与恢复清除过期提示及滚轮监听恢复；Bot 与群聊右键首位 `重命名` 及 `F2` 可进入行内输入框并抑制悬停浮卡、忽略 IME 组合键、支持最大长度 60、`Enter` 提交真实回调与失败提示、`Escape` 或留空取消恢复原名与焦点。
3. 在 `sidebar-order.test.js` 与 `sidebar-p0-orca-align.e2e.test.js` 中验证：4 种排序模式（含活跃或待确认群聊排在空闲主 Bot 前）、2 项真实筛选开关（多选保持菜单打开、键盘方向键遍历单选排序项且父组件重渲染不抢焦点、过滤空态显示清除按钮而非引导卡、仅隐藏已结束任务时保留分组、部分隐藏显示数量与显示全部）、静息选项图标不可见与悬停/筛选显露、非手动排序下跨分组拖拽自动切换手动排序并可撤销还原且不覆盖期间修改的筛选开关。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：对齐 `omnimux` 分栏布局与 `omnimux-bots` 侧边栏三项 P0 交互（空态清理与跳过恢复、Bot/群聊原地行内重命名、全部折叠与悬停选项菜单及拖拽切手动排序），不新增运行时依赖、不改动后端公共协议或工具清单。

### 对标 1：Orca Bots 侧边栏

- 来源：stablyai/orca
- 固定版本：4bb7a267d9ad1c3addefee4960c11a87732daedc
- 证据引用：`src/renderer/src/components/bots/sidebar/SidebarBotsEmptyState.tsx`、`SidebarBotsEmptySection.tsx`、`BotSidebarOptionsMenu.tsx`、`BotsCollapseAllButton.tsx`、`BotSidebarHeaderTools.tsx`、`rows/BotSidebarRow.tsx`、`use-bot-collapse-all.ts`、`src/shared/bots/sidebar/bot-sidebar-view.ts`、`ordering/bot-manual-sort-switch.ts`
- 证据等级：source-read
- 借鉴点：空态仅渲染紧凑引导卡并附带 3 个叠放头像与跳过/隐藏开关；Bot 与群聊行共用原地行内重命名与编辑态收起浮卡；顶栏将全部折叠放在标题旁、将选项按钮设为悬停显隐并在激活筛选时常驻提示点；多选筛选保持菜单打开并在非手动排序下拖拽后切到手动排序并提供撤销提示。
- 不采用及原因：不照搬多主机远端筛选、独立弹窗窗口标记、从链接或其他应用导入，因本仓聚焦本地多 Agent 工作区；同时不引入“隐藏暂停中 Bot”假开关，因当前 Bot 实体无暂停状态字段（仅交接暂停工作以待确认计数呈现）。
- 反面样本或已知限制：Orca 的空态卡片高度随容器宽度折行且依赖外置设置页重新开启 Bots，本仓改为侧栏底部直接提供“开启 Bots 栏”恢复按钮与轻提示，避免用户找不到入口。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 保留收起“项目”贴底样式，仅隐藏空分组并补行内改名弹窗 | 空态仍保留大面积空白，改名仍需弹窗切换上下文，无法按状态筛选排序 | 空态或仅有 1 个 Bot 时侧栏中部整片空黑，多 Bot 场景难以快速收拢或筛选 | 放弃 |
| 方案 B（推荐方案） | 取消收起“项目”的 `margin-top: auto` 并改 `flex: 0 1 auto`；补跳过/隐藏与底部恢复入口；Bot/群聊原地行内改名；顶栏全部折叠与悬停选项菜单及拖拽切手动排序撤销 | 需同步更新 `omnimux` 分栏 CSS 回归断言与 `omnimux-bots` 侧栏测试 | 默认按活跃状态排序可能与纯静态顺序期望不同，通过保持同优先级按既有顺序稳定打平避免意外跳动 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若收起“项目”后在长列表（16 条）场景无法滚动或遮挡“项目”标题，或启用默认排序导致已有端到端交互测试发生契约冲突，则回退对应子规则并重新权衡。
- 最小实验：先在独立可交互 HTML 原型上完成用户评审与双主题窄屏核查，再在隔离工作树运行 `sidebar-split-layout.e2e.test.js`、`sidebar-order.test.js`、`sidebar-1to1-align.e2e.test.js` 及全量 `omnimux-bots`/`omnimux` 回归与静态门禁。
- 原创与许可证声明：全部代码与矢量图标为本仓原创实现，复用既有 `dsh-ui-kit` 与 `--dsw-*` 设计令牌，未复制第三方代码或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `empty state shows dual CTAs and disables 1-click default when no workspace exists`
- `plugins/plugins/omnimux-bots/src/client/bot-team-ui.e2e.test.js` :: `BotTree treats only-hidden bots as no visible bots so custom creation defaults Main Bot switch ON`
- `plugins/plugins/omnimux/src/client/bot-workspace/sidebar-split.test.js` :: `PROJECTS_COLLAPSE_CSS includes dual-pane flex split, 4 fold states, bottom-pinned Projects, and zero forbidden tokens`
- `plugins/plugins/omnimux/src/client/sidebar-split-layout.e2e.test.js` :: `real Chromium: active nav-rail eliminates top blank void above Bots across fold states, heights, and non-split sibling path`
- `plugins/plugins/omnimux-bots/src/client/templates-first-run.e2e.test.js` :: `empty onboard card opens template gallery, filters, prefills readOnlyStart form, validates duplicate names, and submits templateId + firstRun`

说明与新证据：

1. 空态引导卡从双按钮（`创建默认主 Bot`、`自定义创建`）精简并新增跳过隐藏入口（`创建主 Bot`、`自定义`、`跳过`），因此更新上述两项空态引导测试中的按钮文案与第三按钮可用性断言，新覆盖见 `sidebar-p0-orca-align.e2e.test.js`。
2. 经用户拍板取消收起“项目”后固定贴底的 `margin-top: auto`，改为自然贴合展开中 Bots 区域底部（长列表仍撑满并触发滚动），同时新增 `data-omnimux-bots-hidden="true"` 隐藏与恢复条样式，因此同步更新 `sidebar-split.test.js` 用例标题及 CSS 断言（原 4 折叠态与禁用令牌检查保留），新覆盖见 `sidebar-split.test.js` 与 `sidebar-split-layout.e2e.test.js`。
3. `sidebar-split-layout.e2e.test.js` 中收起“项目”几何断言改为紧贴 Bots 底部（差值 ≤ 2px），空 Bots 不再拉伸占满侧栏，溢出 Bots 仍将收起“项目”推至底部；同时将隐藏 Bots 探测属性对齐到真实分栏容器 `splitEl` 并新增收起态无顶边框与恢复条位置断言。
4. `templates-first-run.e2e.test.js`（由并发 PR #1501 合入）原断言为旧双按钮 `.omx-bot-onboard-actions` 文案，现随精简引导卡同步更新为三按钮（`创建主 Bot`、`自定义`、`跳过`），同级 `从模板新建` 模板入口与后续流程断言全部保留不变。

## 回归验证

### 跨分组拖拽切手动排序后的撤销门控与时序

- 输入范围：Bot 跨分组拖拽触发切为手动排序后，分别覆盖正向请求尚在途时点击撤销，以及正向请求被拒绝后点击撤销的两种场景。
- 性质：撤销始终只回滚排序方式与原分组并保留拖拽后新切换的筛选开关；正向请求在途时须等待其完成再发一次回滚，正向请求失败或被跳过时不得误发回滚。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/sidebar-p0-orca-align.e2e.test.js`
- 撤回后失败：暂时移除 `tree.jsx` 撤销回调中的 `!forwardMoveSucceeded || ` 门控并运行 `node --test --test-name-pattern="idle-only filter-empty card" plugins/plugins/omnimux-bots/src/client/sidebar-p0-orca-align.e2e.test.js`，退出码 1，`AssertionError [ERR_ASSERTION]: Undo must not dispatch rollback when forward move failed`，`actual: [ 'sec-b', 'sec-a' ]`，`expected: [ 'sec-b' ]`。
- 恢复后通过：恢复 `tree.jsx` 原样后运行同一命令，退出码 0，1/1 通过。

### 显示选项菜单单选排序项键盘导航与焦点保持

- 输入范围：显示选项菜单展开态下包含 4 个 `role="menuitemradio"` 排序项与 2 个 `role="menuitemcheckbox"` 筛选开关，通过 `ArrowDown` 移动焦点并触发父组件重渲染。
- 性质：方向键须按菜单视觉顺序在 `menuitemradio` 排序项间逐项推进，且父组件重渲染不得把焦点重置回首项。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/sidebar-p0-orca-align.e2e.test.js`
- 撤回后失败：暂时从 `BotSidebarOptionsMenu.jsx` 的 `OPTIONS_MENU_ITEM_SELECTOR` 移除 `, [role="menuitemradio"]:not(:disabled)` 并运行 `node --test --test-name-pattern="collapse-all" plugins/plugins/omnimux-bots/src/client/sidebar-p0-orca-align.e2e.test.js`，退出码 1，`AssertionError [ERR_ASSERTION]: ArrowDown must advance focus across menuitemradio items (got "隐藏空闲 Bot", expected "手动排序拖拽调整顺序，新建项排在末尾")`。
- 恢复后通过：恢复 `BotSidebarOptionsMenu.jsx` 原样后运行同一命令，退出码 0，1/1 通过。

### 隐藏并恢复 Bots 栏后原生滚轮监听重建

- 输入范围：空态或有条目态下点击跳过隐藏 Bots 栏，再点击底部恢复入口重新挂载列表容器，并在 `scrollHeight > clientHeight` 时派发冒泡 `wheel` 事件。
- 性质：恢复显示后的溢出 Bots 列表须重新绑定原生滚轮监听，阻止滚轮事件继续冒泡至外层容器。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/sidebar-p0-orca-align.e2e.test.js`
- 撤回后失败：暂时将 `tree.jsx` 滚轮监听 `useEffect` 依赖从 `[wide, botsHidden]` 改回 `[wide]` 并运行 `node --test --test-name-pattern="wheel/scroll listeners survive hide-restore" plugins/plugins/omnimux-bots/src/client/sidebar-p0-orca-align.e2e.test.js`，退出码 1，`AssertionError [ERR_ASSERTION]: overflowing Bots scroller must stop wheel propagation after restore`，`actual: 1`，`expected: 0`。
- 恢复后通过：恢复 `tree.jsx` 原样后运行同一命令，退出码 0，1/1 通过。
