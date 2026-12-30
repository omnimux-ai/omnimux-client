# 统一输入框提交前与提交后底部间距（Issue #1642）

- **关联 Issue**：`omnimux-ai/omnimux-client#1642`
- **影响范围**：`plugins/packages/client-shared`（`session-guide/styles.js`）、`plugins/plugins/omnimux`（回归用例）
- **决策分级**：`L1` 单点样式缺陷修复（按 `docs/decision-research-template.md` 自动免检外部对标调研）

## 背景与根因

在分栏紧凑态（尤其是右侧栏打开的非全屏分栏）中，用户尚未发送首条消息时（`data-phase="hero"` 且挂载 `[data-omnimux-starter-host]`），输入框底部明显高于发送后（`data-phase="active"`），导致首条消息提交时输入框向下跳动并产生左右轻微位移。

排查真实宿主 DOM（`ConversationContent.tsx` 配合 `ui-renderer` 的 `ANCHOR_STYLE = { display: 'contents' }`）与插件样式后确认两层叠加原因：`InputBar`（`[data-slot="conversation.composer.bar"] > *`，`order: 2`）与 `SessionGuide`（`<section class="omnimux-starter-guide is-compact">`，`order: 3`）同为 `[class*="composerStack"]` 的直接弹性子项：

1. **提交前多出 `18px` 幽灵弹性间距**：`plugins/packages/client-shared/src/session-guide/styles.js` 中 `[data-omnimux-starter-host] [class*="composerStack"]` 设置了 `gap: 18px`，但分栏紧凑态下 `.omnimux-starter-guide` 仅设置了 `height: 0 !important; min-height: 0 !important;` 而未脱离弹性布局（缺少 `display: none !important`）。零高度弹性子项仍占槽位于 `order: 3`，导致 `InputBar` 下方凭空多出 `18px` 行间距；发送首条消息后 `SessionGuide` 卸载，该间距立即消失。
2. **右栏打开分栏下 `--dsh-composer-side-clearance` 不一致（`16px` 对比 `12px`）**：发送后（`active` + `html[data-omnimux-rightbar-open="true"]`），`plugins/plugins/omnimux/src/client/composer-compact.js`（权重 `(0,5,1)`）在 `[data-composer-seat]` 上设置 `--dsh-composer-side-clearance: 12px !important`；而发送前（`hero` + `[data-omnimux-starter-host]`），`session-guide/styles.js`（权重 `(0,6,1)`）将其覆盖为 `16px !important`。叠加第 1 项后，右栏分栏提交前底部留白达 `16px + 18px = 34px`，提交后骤降至 `12px`（垂直落差 `22px`，左右各缩 `4px`）。

## 兄弟路径排查

- 其余 `conversation.input.dock` 占用方：`GoalBar`、`LazyFailedSendRecoveryBar`、`GroupApprovalDock`、`SessionPrefillConsumer`、`ComposerModeTabs` 在非激活态均返回 `null`；`ComposerQuickShortcuts` 与 `ExpertBootstrapBar` 在分栏紧凑态已使用 `display: none !important`。
- `plugins/plugins/omnimux-bots/src/client/styles.css`：`.omx-room-composer` 不挂载 `SessionGuide` 或 `[data-composer-dock]`，底部内边距已固定为 `12px`，无同类问题。
- `[data-omnimux-starter-host][data-omnimux-dock-open]`：探索吸底悬浮态使用独立 `position: fixed` 与动态 `--omnimux-dock-bottom` 垫高，本次不改动。
- 宽屏无右栏欢迎页（`>= 860px` 且右栏关闭）：探索卡片需在输入框下方正常展示，保持现有顶部定位与 `padding-bottom: 0`。
- `InputBar.module.css` 中 `.hero .input { min-height: 52px }` 对比 `.input { min-height: 36px }`：属于上游为新会话两行占位文案保留的最小高度，本次仅统一底部定位与留白，不修改上游只读子模块。

## 方案

仅在 `plugins/packages/client-shared/src/session-guide/styles.js` 的 `GUIDE_CSS` 做三处局部修改：

1. 保留原有 `.omnimux-starter-guide` 归零规则文本（兼容既有静态断言），紧随其后对不含 `.omnimux-starter-notice`、`.omnimux-toast-pill`、`.omnimux-trending-undock` 或 `[role="dialog"]` 的分栏/紧凑态 `.omnimux-starter-guide` 追加 `display: none !important`，消除 `InputBar` 下方的 `18px` 幽灵弹性间距；同时保留 `[class*="composerStack"]` 的 `gap: 18px` 以维持 `heroWorkspaceRow`（`margin-bottom: -8px !important`）与卡片之间 `10px` 间距。
2. 保留右栏关闭窄列 `split-compact` 的 `--dsh-composer-side-clearance: 16px !important`（与提交后右栏关闭窄列 `16px` 及 `qa:composer-side-margin` 契约一致），紧随其后对右栏打开（非全屏）分栏的 `[data-omnimux-starter-host] [data-composer-seat]` 设定 `--dsh-composer-side-clearance: 12px !important`（权重 `(0,6,1)` 稳定高于 `COMPOSER_COMPACT_CSS` 与 `split-compact` 规则），与提交后完全对齐。
3. 在分栏紧凑态 `heroWorkspaceRow` 规则中（不改动基础全屏行规则），将 `width: calc(100% - 32px) !important` 改为 `width: calc(100% - 2 * var(--dsh-composer-side-clearance, 16px)) !important`，确保工作区行在 `12px` 与 `16px` 两档均与输入框卡片左右对齐。

## 假设

1. 将无提示/无弹窗/无收起按钮的紧凑态 `.omnimux-starter-guide` 设为 `display: none !important` 后，`composerStack` 不会再在 `InputBar` 下方插入 `18px` 弹性间距，且存在提示条、toast、收起按钮或对话框时仍可正常显示。
2. 在右栏打开的非全屏分栏中将 `[data-omnimux-starter-host] [data-composer-seat]` 的 `--dsh-composer-side-clearance` 设为 `12px !important`，可使提交前与提交后无论样式表注入顺序如何均保持左/右/底 `12px` 一致；右栏关闭的窄屏（`390px` / `520px`）保持提交前后均为 `16px` 一致。
3. 将分栏紧凑态 `heroWorkspaceRow` 宽度改为 `calc(100% - 2 * var(--dsh-composer-side-clearance, 16px))` 后，工作区行与输入框卡片在 `12px` 与 `16px` 两档均保持左右缘对齐且无重叠。

## 证伪方式

1. 在无头 Chromium 端到端回归用例 `plugins/plugins/omnimux/src/client/composer-bottom-spacing.e2e.test.js` 中，还原真实槽位 DOM（`display: contents` 的 `conversation.input.dock` 与 `conversation.composer.bar` 包裹 `.omnimux-starter-guide` 与 `.InputBar_root`），逐项对比提交前与提交后在右栏打开分栏（深/浅双主题、两种样式注入顺序）、右栏关闭窄列（`390px`、`520px`）、含 `.omnimux-starter-notice` 紧凑态与宽屏欢迎页下的 `guideDisplay`、`bottomGap`、`leftGap`、`rightGap` 与工作区行间距；任一偏离预期超过 `1px` 或发生重叠即证伪。
2. 在同一测试文件上执行双向证伪：临时将 `plugins/packages/client-shared/src/session-guide/styles.js` 恢复至 `origin/main` 并重跑测试，必须因业务断言失败（提交前 `bottomGap` 偏高且 `guideDisplay` 非 `none`）；恢复修复后重跑必须全部通过。

## 回归验证

### 输入框提交前底部多出弹性间距且右栏分栏留白不一致

- 输入范围：右栏打开非全屏分栏（深/浅双主题、两种样式注入顺序，提交前与提交后对比）、右栏关闭窄列（`390px` 与 `520px`）、含 `.omnimux-starter-notice` 的紧凑态引导宿主、以及 `1440px` 宽屏欢迎页。
- 性质：无提示/无弹窗/无收起按钮的紧凑态 `.omnimux-starter-guide` 必须 `display: none` 且高度为 `0`；右栏打开分栏下提交前与提交后左/右/底留白均约 `12px` 且彼此差值 `<= 1px`；右栏关闭窄列下提交前与提交后均约 `16px` 且差值 `<= 1px`；工作区行与输入框左右缘差值 `<= 1px` 且无垂直重叠；含提示条时引导宿主保持可见；宽屏欢迎页保持可见且 `InputBar` 根容器 `paddingBottom` 为 `0px`。
- 属性用例：`plugins/plugins/omnimux/src/client/composer-bottom-spacing.e2e.test.js`
- 撤回后失败：临时将 `plugins/packages/client-shared/src/session-guide/styles.js` 恢复至 `origin/main` 后运行 `node --test plugins/plugins/omnimux/src/client/composer-bottom-spacing.e2e.test.js`，退出码 `1`，`1` 通过 `1` 失败，业务断言报 `AssertionError [ERR_ASSERTION]: dark_guide_last: compact guide must leave flex flow`。
- 恢复后通过：恢复修改后运行同一命令退出码 `0`，`2/2` 用例全部通过，`0` 失败 `0` 跳过。
